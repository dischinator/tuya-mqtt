const TuyaDevice = require('./tuya-device')
const debug = require('debug')('tuya-mqtt:device-detect')
const debugDiscovery = require('debug')('tuya-mqtt:discovery')
const debugCommand = require('debug')('tuya-mqtt:command')
const debugState = require('debug')('tuya-mqtt:state')
const debugError = require('debug')('tuya-mqtt:error')
const utils = require('../lib/utils')

// Wartezeit nach dem Start, bevor eine noch nicht verbundene Leuchte in HA als 'aus' gemeldet wird
const STARTUP_OFFLINE_DELAY = 10

// Schnelles Erkennen von Ein-/Ausschalten per Wandschalter (Standardwerte, reconnectDelay
// und heartbeatInterval per devices.conf änderbar). Gemessen: Leuchte meldet sich ~2,4 s
// nach dem Einschalten im Netz, lehnt dann noch ~0-2 s ab, bis ihr Tuya-Dienst läuft.
const RECONNECT_DELAY = 0.5       // Sekunden Pause nach Timeout/nicht erreichbar/Trennung
const REFUSED_RETRY_DELAY = 300   // ms Pause nach abgelehnter Verbindung (Leuchte startet)
const HEARTBEAT_INTERVAL = 3      // Sekunden, Ausfall fällt nach max. ~5 s auf (statt ~12 s)
const CONNECT_CHECK_DELAY = 300   // ms

class RGBTWLight extends TuyaDevice {
    constructor(deviceInfo) {
        super(deviceInfo)
        // Retain (CONFIG.retain) nur für die reinen HA-Topics ha_state, brightness_state und
        // color_mode_state; alle übrigen Topics (auch für FHEM) bleiben ohne Retain
        this.haRetain = !!deviceInfo.retain

        // Nach Stromlosigkeit (Wandschalter) startet die Leuchte mit ihrer Standardhelligkeit:
        // letzten Modus/Helligkeit/Farbe merken und nach dem Wiederverbinden zurücksetzen
        // (abschaltbar per restoreOnReconnect: false in devices.conf)
        this.restoreOnReconnect = this.config.restoreOnReconnect !== false
        if (!(this.config.reconnectDelay > 0)) {
            this.reconnectDelay = RECONNECT_DELAY
        }
        this.refusedRetryDelay = Math.min(REFUSED_RETRY_DELAY, this.reconnectDelay * 1000)
        if (!(this.config.heartbeatInterval > 0)) {
            this.heartbeatInterval = HEARTBEAT_INTERVAL
        }
        this.connectCheckDelay = CONNECT_CHECK_DELAY

        this.publishStartupOfflineState()
    }

    async init() {
        // Zuerst den vor der Trennung gemerkten Zustand wiederherstellen, damit die Leuchte
        // möglichst kurz mit ihrer Standardhelligkeit leuchtet
        await this.restoreLastState()

        // If no manual config try to detect device settings
        if (!this.config.dpsPower) { 
            await this.guessLightInfo()
        }

        // If detection failed and no manual config return without initializing
        if (!this.configureLight()) {
            debug('Automatic discovery of Tuya bulb settings failed and no manual configuration') 
            return
        }

        // Send home assistant discovery data and give it a second before sending state updates
        this.initDiscovery()
        await utils.sleep(1)

        // Get initial states and start publishing topics
        this.getStates()
    }

    // Gerätespezifische Werte aus devices.conf bzw. der automatischen Erkennung übernehmen
    // und die Friendly Topics aufbauen. Liefert false, wenn dpsPower weder konfiguriert
    // noch erkannt ist (die Erkennung braucht ein verbundenes Gerät).
    configureLight() {
        const guess = this.guess || {}
        if (!this.config.dpsPower && !guess.dpsPower) {
            return false
        }

        // Set device specific variables
        this.config.dpsPower = this.config.dpsPower ? this.config.dpsPower : guess.dpsPower
        this.config.dpsMode = this.config.dpsMode ? this.config.dpsMode : guess.dpsMode
        this.config.dpsWhiteValue = this.config.dpsWhiteValue ? this.config.dpsWhiteValue : guess.dpsWhiteValue
        this.config.whiteValueScale = this.config.whiteValueScale ? this.config.whiteValueScale : guess.whiteValueScale
        this.config.dpsColorTemp = this.config.dpsColorTemp ? this.config.dpsColorTemp : guess.dpsColorTemp
        this.config.minColorTemp = this.config.minColorTemp ? this.config.minColorTemp : 154 // ~6500K
        this.config.maxColorTemp = this.config.maxColorTemp ? this.config.maxColorTemp : 400 // ~2500K
        this.config.colorTempScale = this.config.colorTempScale ? this.config.colorTempScale : guess.colorTempScale
        this.config.dpsColor = this.config.dpsColor ? this.config.dpsColor : guess.dpsColor
        this.config.colorType = this.config.colorType ? this.config.colorType : guess.colorType
        this.applyLightDefaults()

        this.deviceData.mdl = 'RGBTW Light'
        this.isRgbtwLight = true

        // Set white value transform math
        let whiteValueStateMath
        let whiteValueCommandMath
        if (this.config.whiteValueScale === 255) {
            // Devices with brightness scale of 255 seem to not allow values
            // less then 25 (10%) without producing timeout errors.
            whiteValueStateMath = '/2.3-10.86'
            whiteValueCommandMath = '*2.3+25'
        } else {
            // For other scale (usually 1000), 10-1000 seems OK.
            whiteValueStateMath = '/('+this.config.whiteValueScale+'/100)'
            whiteValueCommandMath = '*('+this.config.whiteValueScale+'/100)'
        }

        // Map generic DPS topics to device specific topic names
        this.deviceTopics = {
            state: {
                key: this.config.dpsPower,
                type: 'bool'
            },
            white_brightness_state: { 
                key: this.config.dpsWhiteValue,
                type: 'int',
                topicMin: 0,
                topicMax: 100,
                stateMath: whiteValueStateMath,
                commandMath: whiteValueCommandMath
            },
            hs_state: {
                key: this.config.dpsColor,
                type: this.config.colorType,
                components: 'h,s'
            },
            color_brightness_state: {
                key: this.config.dpsColor,
                type: this.config.colorType,
                components: 'b'
            },
            hsb_state: {
                key: this.config.dpsColor,
                type: this.config.colorType,
                components: 'h,s,b'
            },
            mode_state: {
                key: this.config.dpsMode,
                type: 'str'
            }
        }

        // If device supports Color Temperature add color temp device topic
        if (this.config.dpsColorTemp) {
            // Values used for tranforming from 1-255 scale to mireds range
            const rangeFactor = (this.config.maxColorTemp-this.config.minColorTemp)/100
            const scaleFactor = this.config.colorTempScale/100
            const tuyaMaxColorTemp = this.config.maxColorTemp/rangeFactor*scaleFactor

            this.deviceTopics.color_temp_state = {
                key: this.config.dpsColorTemp,
                type: 'int',
                topicMin: this.config.minColorTemp,
                topicMax: this.config.maxColorTemp,
                stateMath: '/'+scaleFactor+'*-'+rangeFactor+'+'+this.config.maxColorTemp,
                commandMath: '/'+rangeFactor+'*-'+scaleFactor+'+'+tuyaMaxColorTemp
            }
        }

        return true
    }

    // Fehlende Werte bei nur teilweise manueller Konfiguration (dpsPower gesetzt, dann läuft
    // keine automatische Erkennung) mit den typischen Werten der jeweiligen DPS-Belegung
    // ergänzen, sonst entstehen Ausdrücke wie '/(undefined/100)' und mathjs wirft Fehler
    applyLightDefaults() {
        const defaults = (this.config.dpsPower == 1)
            ? { dpsMode: 2, dpsWhiteValue: 3, whiteValueScale: 255, colorTempScale: 255, dpsColor: 5, colorType: 'hsbhex' }
            : { dpsMode: 21, dpsWhiteValue: 22, whiteValueScale: 1000, colorTempScale: 1000, dpsColor: 24, colorType: 'hsb' }
        const applied = []
        for (const [key, value] of Object.entries(defaults)) {
            if (!this.config[key]) {
                this.config[key] = value
                applied.push(key+'='+value)
            }
        }
        if (applied.length) {
            debug('Device '+this.options.id+': missing light settings, using defaults: '+applied.join(', '))
        }
    }

    initDiscovery() {
        const configTopic = 'homeassistant/light/'+this.config.id+'/config'

        const discoveryData = {
            // name: (this.config.name) ? this.config.name : this.config.id,
            name: null,   // Entity übernimmt den Gerätenamen (device.name), keine Doppelung
            // ha_state statt state: stromlose Leuchte = 'off' (state/status bleiben für FHEM unverändert)
            state_topic: this.baseTopic+'ha_state',
            command_topic: this.baseTopic+'command',
            payload_on: 'on',
            payload_off: 'off',
            // Modusabhängige Helligkeit (Weiß- oder Farbhelligkeit), siehe publishTopics()/processDeviceCommand()
            brightness_state_topic: this.baseTopic+'brightness_state',
            brightness_command_topic: this.baseTopic+'brightness_command',
            brightness_scale: 100,
            hs_state_topic: this.baseTopic+'hs_state',
            hs_command_topic: this.baseTopic+'hs_command',
            // Nicht verfügbar nur, wenn der Proxy selbst weg ist (LWT, retained)
            availability_topic: this.topic+'proxy/LWT',
            payload_available: 'online',
            payload_not_available: 'offline',
            unique_id: this.config.id,
            device: this.deviceData
        }

        if (this.config.dpsColorTemp) {
            discoveryData.color_temp_state_topic = this.baseTopic+'color_temp_state'
            discoveryData.color_temp_command_topic = this.baseTopic+'color_temp_command'
            discoveryData.min_mireds = this.config.minColorTemp
            discoveryData.max_mireds = this.config.maxColorTemp
            // color_mode explizit melden (hs/color_temp), statt HA ihn aus dem zuletzt
            // empfangenen hs_state/color_temp_state ableiten zu lassen
            discoveryData.color_mode_state_topic = this.baseTopic+'color_mode_state'
        }

        debugDiscovery('Home Assistant config topic: '+configTopic)
        debugDiscovery(discoveryData)
        this.publishMqtt(configTopic, JSON.stringify(discoveryData))

        // Diagnose-Sensor "Strom": zeigt, ob die Leuchte erreichbar (bestromt) ist
        const powerConfigTopic = 'homeassistant/binary_sensor/'+this.config.id+'_power/config'
        const powerDiscoveryData = {
            name: 'Strom',
            unique_id: this.config.id+'_power',
            device_class: 'power',
            entity_category: 'diagnostic',
            state_topic: this.baseTopic+'status',
            payload_on: 'online',
            payload_off: 'offline',
            availability_topic: this.topic+'proxy/LWT',
            payload_available: 'online',
            payload_not_available: 'offline',
            device: this.deviceData
        }
        debugDiscovery('Home Assistant config topic: '+powerConfigTopic)
        debugDiscovery(powerDiscoveryData)
        this.publishMqtt(powerConfigTopic, JSON.stringify(powerDiscoveryData))
    }

    // ---- Home Assistant: ha_state ------------------------------------------------------
    // ha_state entspricht state, solange die Leuchte verbunden ist, und ist 'off', wenn sie
    // nicht erreichbar ist (z. B. per Wandschalter stromlos). Verfügbarkeit in HA kommt
    // über das Proxy-LWT, state und status bleiben für FHEM unverändert.

    // Reine HA-Topics, retained gemäß CONFIG.retain
    publishHaTopic(topic, message) {
        debugState(this.baseTopic+topic, message)
        this.mqttClient.publish(this.baseTopic+topic, message, { qos: this.qos, retain: this.haRetain })
    }

    publishHaState(state) {
        this.publishHaTopic('ha_state', state)
    }

    // Beim Start: noch nicht verbundene Leuchte einmal mit Discovery, ha_state 'off' und
    // status 'offline' (für den Sensor "Strom") melden, damit HA nicht auf "unbekannt" steht.
    // Sobald die Leuchte verbunden ist, sendet tuya-device.js wie bisher status 'online'.
    async publishStartupOfflineState() {
        await utils.sleep(STARTUP_OFFLINE_DELAY)
        await this.publishOfflineState(true)
    }

    // Discovery + ha_state 'off' für eine nicht verbundene Leuchte (Discovery nur möglich,
    // wenn dpsPower usw. in devices.conf stehen oder schon einmal erkannt wurden)
    async publishOfflineState(publishStatus) {
        if (this.available) return
        if (!this.configureLight()) {
            debugDiscovery('Device '+this.options.id+' not connected and no dpsPower configured, discovery is sent after first connect')
            return
        }
        this.initDiscovery()
        await utils.sleep(1)
        if (!this.available) {
            if (publishStatus) {
                this.publishMqtt(this.baseTopic+'status', 'offline')
            }
            this.publishHaState('off')
        }
    }

    // Trennung einer verbundenen Leuchte → Zustand merken, sofort 'off'
    onAvailabilityChange(available, previous) {
        if (!available && previous === true && this.config.dpsPower) {
            this.saveLastState()
            this.publishHaState('off')
        }
    }

    // ---- Zustand nach Stromlosigkeit wiederherstellen ----------------------------------
    // Beim Verbindungsverlust die zuletzt gemeldeten Rohwerte (Modus und je nach Modus
    // Weißhelligkeit/Farbtemperatur bzw. Farbe) merken. Den Ein/Aus-Zustand nicht: wer per
    // Wandschalter einschaltet, will Licht. Szenenmodus wird nicht wiederhergestellt.
    saveLastState() {
        this.lastState = undefined
        if (!this.restoreOnReconnect) return

        const value = (key) => (key && this.dps[key] && this.dps[key].hasOwnProperty('val')) ? this.dps[key].val : undefined
        const mode = value(this.config.dpsMode)
        let keys
        if (mode === 'white') {
            keys = [this.config.dpsWhiteValue, this.config.dpsColorTemp]
        } else if (mode === 'colour') {
            keys = [this.config.dpsColor]
        } else {
            return
        }

        const data = {}
        for (const key of keys) {
            const val = value(key)
            if (val !== undefined && val !== null && val !== '') {
                data[key] = val
            }
        }
        if (!Object.keys(data).length) return

        data[this.config.dpsMode] = mode
        this.lastState = data
        debugState('Device '+this.options.id+': saved state for restore after reconnect -> '+JSON.stringify(data))
    }

    // Gemerkten Zustand einmalig mit einem einzigen Set-Befehl an die Leuchte senden
    async restoreLastState() {
        const data = this.lastState
        this.lastState = undefined
        if (!data || !this.restoreOnReconnect) return

        debugCommand('Device '+this.options.id+': restoring state after reconnect -> '+JSON.stringify(data))
        await this.set({ multiple: true, data: data })
    }

    // homeassistant/status online: verbundene Leuchten wie bisher (status, init),
    // getrennte Leuchten nur Discovery + status 'offline' + ha_state 'off'. Kein init(),
    // da getStates() sonst connected=true setzt und die Heartbeat-Überwachung eine
    // zusätzliche Reconnect-Schleife neben der laufenden startet.
    async republish() {
        if (this.available) {
            await super.republish()
        } else {
            // status vorab (auch ohne Discovery, falls dpsPower noch unbekannt), nach der
            // Discovery nochmals, damit der Sensor "Strom" ihn sicher erhält
            this.publishMqtt(this.baseTopic+'status', 'offline')
            await this.publishOfflineState(true)
        }
    }

    // ---- Befehle an getrennte Leuchten verwerfen ---------------------------------------
    isReachable() {
        return !!this.available && this.device.isConnected()
    }

    ignoreCommandIfOffline(command) {
        if (this.isReachable()) return false
        debugCommand('Device '+this.options.id+' is not connected, ignoring command: '+command)
        return true
    }

    processCommand(message, commandTopic) {
        if (this.ignoreCommandIfOffline(commandTopic+' '+message)) return
        super.processCommand(message, commandTopic)
    }

    processDpsCommand(message) {
        if (this.ignoreCommandIfOffline('dps '+message)) return
        super.processDpsCommand(message)
    }

    processDpsKeyCommand(message, dpsKey) {
        if (this.ignoreCommandIfOffline('dps/'+dpsKey+' '+message)) return
        super.processDpsKeyCommand(message, dpsKey)
    }

    // ---- Home Assistant: modusabhängige Topics -------------------------------------------
    // Die zusätzlichen Topics brightness_state/brightness_command und color_mode_state hängen
    // vom Modus-DPS ab und passen daher nicht ins deviceTopics-Schema (ein Topic = ein DPS).
    // Alle bestehenden Topics (u. a. für FHEM) bleiben unverändert, nur hs_state (wird nur
    // von HA genutzt) entfällt im Weißlicht-Modus.

    // Modus für die Befehlsweiterleitung: zuletzt gesendeter Modus hat Vorrang vor dem
    // gemeldeten, solange das Gerät den Moduswechsel noch nicht bestätigt hat
    isWhiteMode(useCommandMode) {
        if (useCommandMode && this.commandMode) {
            return this.commandMode === 'white'
        }
        return !!(this.dps[this.config.dpsMode] && this.dps[this.config.dpsMode].val === 'white')
    }

    isDpsUpdated(key) {
        return !!(key && this.dps[key] && this.dps[key].updated)
    }

    // Gerät meldet einen Modus → gemerkten Befehlsmodus verwerfen
    updateState(data) {
        if (data && data.dps && data.dps.hasOwnProperty(this.config.dpsMode)) {
            this.commandMode = undefined
        }
        super.updateState(data)
    }

    // Jeden gesendeten Moduswechsel merken (aus setLight() oder mode_command)
    set(command) {
        if (command && command.dps == this.config.dpsMode && typeof command.set === 'string') {
            this.commandMode = command.set
        }
        return super.set(command)
    }

    // hs_state nur im Farb-/Szenenmodus senden, damit HA im Weißmodus nicht auf hs wechselt
    getTopicState(deviceTopic, value) {
        if (deviceTopic === this.deviceTopics.hs_state && this.isWhiteMode()) {
            return undefined
        }
        return super.getTopicState(deviceTopic, value)
    }

    publishTopics() {
        if (!this.connected) return

        // updated-Flags vorher lesen, super.publishTopics() setzt sie zurück
        const modeUpdated = this.isDpsUpdated(this.config.dpsMode)
        const whiteUpdated = this.isDpsUpdated(this.config.dpsWhiteValue)
        const colorUpdated = this.isDpsUpdated(this.config.dpsColor)
        const powerUpdated = this.isDpsUpdated(this.config.dpsPower)

        super.publishTopics()

        // ha_state bei jeder state-Änderung mitsenden (nur bei verbundener Leuchte)
        if (powerUpdated && this.available) {
            const state = this.getTopicState(this.deviceTopics.state, this.dps[this.config.dpsPower].val)
            if (state) {
                this.publishHaState(state)
            }
        }

        const white = this.isWhiteMode()

        // brightness_state: im Weißmodus Weißhelligkeit, sonst Farbhelligkeit (beides 0-100)
        if (modeUpdated || (white ? whiteUpdated : colorUpdated)) {
            const deviceTopic = this.deviceTopics[white ? 'white_brightness_state' : 'color_brightness_state']
            const dps = this.dps[deviceTopic.key]
            if (dps && dps.hasOwnProperty('val')) {
                const state = this.getTopicState(deviceTopic, dps.val)
                if (state) {
                    this.publishHaTopic('brightness_state', state)
                }
            }
        }

        // color_mode_state nach den übrigen Topics senden, damit er das Letzte ist, was HA sieht
        if (this.config.dpsColorTemp && modeUpdated) {
            this.publishHaTopic('color_mode_state', white ? 'color_temp' : 'hs')
        }
    }

    // brightness_command je nach Modus an white_brightness_command bzw.
    // color_brightness_command weiterreichen (gleiche Skalierung/commandMath)
    processDeviceCommand(command, commandTopic) {
        if (commandTopic === 'brightness_command') {
            commandTopic = this.isWhiteMode(true) ? 'white_brightness_command' : 'color_brightness_command'
        }
        super.processDeviceCommand(command, commandTopic)
    }

    async guessLightInfo() {
        try {
            await this.detectLightInfo()
        } catch (err) {
            debugError('Automatic detection for device '+this.options.id+' failed: '+(err && err.message ? err.message : err))
        }
    }

    async detectLightInfo() {
        this.guess = new Object()
        debug('Attempting to detect light capabilites and DPS values...')
        debug('Querying DPS 2 for white/color mode setting...')

        // Check if DPS 2 contains typical values for RGBTW light
        const mode2 = await this.device.get({"dps": 2})
        const mode21 = await this.device.get({"dps": 21})
        if (mode2 && (mode2 === 'white' || mode2 === 'colour' || mode2.toString().includes('scene'))) {
            debug('Detected likely Tuya color bulb at DPS 1-5, checking more details...')
            this.guess = {'dpsPower': 1, 'dpsMode': 2, 'dpsWhiteValue': 3, 'whiteValueScale': 255, 'dpsColorTemp': 4, 'colorTempScale': 255, 'dpsColor': 5}
        } else if (mode21 && (mode21 === 'white' || mode21 === 'colour' || mode21.toString().includes('scene'))) {
            debug('Detected likely Tuya color bulb at DPS 20-24, checking more details...')
            this.guess = {'dpsPower': 20, 'dpsMode': 21, 'dpsWhiteValue': 22, 'whiteValueScale': 1000, 'dpsColorTemp': 23, 'colorTempScale': 1000, 'dpsColor': 24}
        }

        if (this.guess.dpsPower) {
            debug('Attempting to detect if bulb supports color temperature...')
            const colorTemp = await this.device.get({"dps": this.guess.dpsColorTemp})
            if (colorTemp !== '' && colorTemp >= 0 && colorTemp <= this.guess.colorTempScale) {
                debug('Detected likely color temperature support')
            } else {
                debug('No color temperature support detected')
                this.guess.dpsColorTemp = 0
            }
            debug('Attempting to detect Tuya color format used by device...')
            const color = await this.device.get({"dps": this.guess.dpsColor})
            if (this.guess.dpsPower === 1) {
                this.guess.colorType = (color && color.length === 12) ? 'hsb' : 'hsbhex'
            } else {
                this.guess.colorType = (color && color.length === 14) ? 'hsbhex' : 'hsb'
            }
            debug ('Detected Tuya color format '+this.guess.colorType.toUpperCase())
        }
    }
}

module.exports = RGBTWLight
