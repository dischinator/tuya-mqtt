const TuyaDevice = require('./tuya-device')
const debug = require('debug')('tuya-mqtt:device-detect')
const debugDiscovery = require('debug')('tuya-mqtt:discovery')
const utils = require('../lib/utils')

class RGBTWLight extends TuyaDevice {
    async init() {
        // If no manual config try to detect device settings
        if (!this.config.dpsPower) { 
            await this.guessLightInfo()
        }

        // If detection failed and no manual config return without initializing
        if (!this.config.dpsPower && (!!this.guess || !this.guess.dpsPower)) {
            debug('Automatic discovery of Tuya bulb settings failed and no manual configuration') 
            return
        }     

        // Set device specific variables
        this.config.dpsPower = this.config.dpsPower ? this.config.dpsPower : this.guess.dpsPower
        this.config.dpsMode = this.config.dpsMode ? this.config.dpsMode : this.guess.dpsMode
        this.config.dpsWhiteValue = this.config.dpsWhiteValue ? this.config.dpsWhiteValue : this.guess.dpsWhiteValue
        this.config.whiteValueScale = this.config.whiteValueScale ? this.config.whiteValueScale : this.guess.whiteValueScale
        this.config.dpsColorTemp = this.config.dpsColorTemp ? this.config.dpsColorTemp : this.guess.dpsColorTemp
        this.config.minColorTemp = this.config.minColorTemp ? this.config.minColorTemp : 154 // ~6500K
        this.config.maxColorTemp = this.config.maxColorTemp ? this.config.maxColorTemp : 400 // ~2500K
        this.config.colorTempScale = this.config.colorTempScale ? this.config.colorTempScale : this.guess.colorTempScale
        this.config.dpsColor = this.config.dpsColor ? this.config.dpsColor : this.guess.dpsColor
        this.config.colorType = this.config.colorType ? this.config.colorType : this.guess.colorType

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

        // Send home assistant discovery data and give it a second before sending state updates
        this.initDiscovery()
        await utils.sleep(1)

        // Get initial states and start publishing topics
        this.getStates()
    }

    initDiscovery() {
        const configTopic = 'homeassistant/light/'+this.config.id+'/config'

        const discoveryData = {
            // name: (this.config.name) ? this.config.name : this.config.id,
            name: null,   // Entity übernimmt den Gerätenamen (device.name), keine Doppelung
            state_topic: this.baseTopic+'state',
            command_topic: this.baseTopic+'command',
            payload_on: 'on',
            payload_off: 'off',
            // Modusabhängige Helligkeit (Weiß- oder Farbhelligkeit), siehe publishTopics()/processDeviceCommand()
            brightness_state_topic: this.baseTopic+'brightness_state',
            brightness_command_topic: this.baseTopic+'brightness_command',
            brightness_scale: 100,
            hs_state_topic: this.baseTopic+'hs_state',
            hs_command_topic: this.baseTopic+'hs_command',
            availability_topic: this.baseTopic+'status',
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

        super.publishTopics()

        const white = this.isWhiteMode()

        // brightness_state: im Weißmodus Weißhelligkeit, sonst Farbhelligkeit (beides 0-100)
        if (modeUpdated || (white ? whiteUpdated : colorUpdated)) {
            const deviceTopic = this.deviceTopics[white ? 'white_brightness_state' : 'color_brightness_state']
            const dps = this.dps[deviceTopic.key]
            if (dps && dps.hasOwnProperty('val')) {
                const state = this.getTopicState(deviceTopic, dps.val)
                if (state) {
                    this.publishMqtt(this.baseTopic+'brightness_state', state, true)
                }
            }
        }

        // color_mode_state nach den übrigen Topics senden, damit er das Letzte ist, was HA sieht
        if (this.config.dpsColorTemp && modeUpdated) {
            this.publishMqtt(this.baseTopic+'color_mode_state', white ? 'color_temp' : 'hs', true)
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
