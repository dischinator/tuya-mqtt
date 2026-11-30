#!/usr/bin/env node
const fs = require('fs')
const path = require('path')
const mqtt = require('mqtt')
const json5 = require('json5')
const debug = require('debug')('tuya-mqtt:info')
const debugCommand = require('debug')('tuya-mqtt:command')
const debugError = require('debug')('tuya-mqtt:error')
const SimpleSwitch = require('./devices/simple-switch')
const SimpleDimmer = require('./devices/simple-dimmer')
const RGBTWLight = require('./devices/rgbtw-light')
const GenericDevice = require('./devices/generic-device')
const utils = require('./lib/utils')

var CONFIG = undefined
var tuyaDevices = new Array()

// Setup Exit Handlers
// (bind() setzt nur 'this', nicht das Argument, daher eigene Handler mit Exit-Code)
process.on('exit', disconnectDevices)
process.on('SIGINT', () => processExit(0))
process.on('SIGTERM', () => processExit(0))
process.on('uncaughtException', (err) => {
    console.error('Uncaught exception:', err)
    processExit(1)
})

let devicesDisconnected = false
function disconnectDevices() {
    if (devicesDisconnected) return
    devicesDisconnected = true
    for (let tuyaDevice of tuyaDevices) {
        tuyaDevice.device.disconnect()
    }
}

// Disconnect from and publish offline status for all devices on exit
async function processExit(exitCode) {
    disconnectDevices()
    debug('Exit code: '+exitCode)
    await utils.sleep(1)
    process.exit(exitCode)
}

// Get new deivce based on configured type
function getDevice(configDevice, mqttClient) {
    const deviceInfo = {
        configDevice: configDevice,
        mqttClient: mqttClient,
        topic: CONFIG.topic,
        qos: CONFIG.qos,
        retain: CONFIG.retain   // wird nur für reine HA-Topics genutzt (RGBTW-Leuchten)
    }
    switch (configDevice.type) {
        case 'SimpleSwitch':
            return new SimpleSwitch(deviceInfo)
            break;
        case 'SimpleDimmer':
            return new SimpleDimmer(deviceInfo)
            break;
        case 'RGBTWLight':
            return new RGBTWLight(deviceInfo)
            break;
    }
    return new GenericDevice(deviceInfo)
}

function initDevices(configDevices, mqttClient) {
    // 'connect' kommt auch nach jedem Reconnect zum Broker: Geräte nur einmal anlegen,
    // sonst gäbe es jedes Gerät (inkl. Tuya-Verbindung) mehrfach
    if (tuyaDevices.length) {
        debug('Reconnected to MQTT server, devices already initialized')
        return
    }
    for (let configDevice of configDevices) {
        const newDevice = getDevice(configDevice, mqttClient)
        tuyaDevices.push(newDevice)
    }
}

// Republish devices 2x with 30 seconds sleep if restart of HA is detected
async function republishDevices() {
    for (let i = 0; i < 2; i++) {
        debug('Resending device config/state in 30 seconds')
        await utils.sleep(30)
        for (let device of tuyaDevices) {
            device.republish()
        }
        await utils.sleep(2)
    }
}

// Main code function
const main = async() => {
    let configDevices
    let mqttClient

    // Config file is optional if all required settings come from environment
    // variables. Precedence: environment variable > config file > default.
    const configFile = process.env.TUYA_MQTT_CONFIG
        ? path.resolve(process.env.TUYA_MQTT_CONFIG)
        : path.join(__dirname, 'config.json')
    if (fs.existsSync(configFile)) {
        try {
            CONFIG = require(configFile)
        } catch (e) {
            console.error('Unable to read configuration file '+configFile+'!')
            debugError(e)
            process.exit(1)
        }
    } else {
        CONFIG = {}
    }

    const envConfig = {
        host: process.env.TUYA_MQTT_HOST,
        port: process.env.TUYA_MQTT_PORT && Number(process.env.TUYA_MQTT_PORT),
        topic: process.env.TUYA_MQTT_TOPIC,
        mqtt_user: process.env.TUYA_MQTT_USER,
        mqtt_pass: process.env.TUYA_MQTT_PASS,
        qos: process.env.TUYA_MQTT_QOS && Number(process.env.TUYA_MQTT_QOS),
        retain: process.env.TUYA_MQTT_RETAIN && process.env.TUYA_MQTT_RETAIN === 'true',
        mqtt_protocol: process.env.TUYA_MQTT_PROTOCOL,
        mqtt_ca: process.env.TUYA_MQTT_CA,
        mqtt_reject_unauthorized: process.env.TUYA_MQTT_REJECT_UNAUTHORIZED &&
            process.env.TUYA_MQTT_REJECT_UNAUTHORIZED !== 'false'
    }
    for (const [key, value] of Object.entries(envConfig)) {
        if (value !== undefined && value !== '') CONFIG[key] = value
    }

    const missing = ['host', 'topic'].filter(key => !CONFIG[key])
    if (missing.length) {
        console.error('Configuration file not found or incomplete! Missing setting(s): '+missing.join(', ')+
            ' (set in '+configFile+' or via '+missing.map(key => 'TUYA_MQTT_'+key.toUpperCase()).join(', ')+')')
        process.exit(1)
    }

    // Basis-Topic immer mit abschließendem '/', Geräte-Topics werden direkt angehängt
    if (!CONFIG.topic.endsWith('/')) {
        CONFIG.topic += '/'
    }

    if (typeof CONFIG.qos == 'undefined') {
        CONFIG.qos = 1
    } else if (![0, 1, 2].includes(Number(CONFIG.qos))) {
        console.error('Invalid qos "'+CONFIG.qos+'" (allowed: 0, 1, 2), using 1')
        CONFIG.qos = 1
    }
    CONFIG.qos = Number(CONFIG.qos)
    if (typeof CONFIG.retain == 'undefined') {
        CONFIG.retain = false
    }

    // Optional TLS: mqtt_protocol "mqtts" (default port 8883), certificate is
    // verified against Node's built-in CAs or the CA file given in mqtt_ca
    if (CONFIG.mqtt_protocol && !['mqtt', 'mqtts'].includes(CONFIG.mqtt_protocol)) {
        console.error('Invalid mqtt_protocol "'+CONFIG.mqtt_protocol+'" (allowed: mqtt, mqtts)')
        process.exit(1)
    }
    let mqttCa
    if (CONFIG.mqtt_ca) {
        try {
            mqttCa = fs.readFileSync(CONFIG.mqtt_ca)
        } catch (e) {
            console.error('Unable to read CA file '+CONFIG.mqtt_ca+'!')
            debugError(e)
            process.exit(1)
        }
    }

    try {
        configDevices = fs.readFileSync(process.env.TUYA_MQTT_DEVICES || './devices.conf', 'utf8')
        configDevices = json5.parse(configDevices)
    } catch (e) {
        console.error('Devices file not found!')
        debugError(e)
        process.exit(1)
    }

    if (!configDevices.length) {
        console.error('No devices found in devices file!')
        process.exit(1)
    }

    mqttClient = mqtt.connect({
        host: CONFIG.host,
        port: CONFIG.port,
        username: CONFIG.mqtt_user,
        password: CONFIG.mqtt_pass,
        protocol: CONFIG.mqtt_protocol,
        ca: mqttCa,
        rejectUnauthorized: CONFIG.mqtt_reject_unauthorized !== false,
        will: {
          topic: CONFIG.topic + 'proxy/LWT',
          payload: 'offline',
          qos: CONFIG.qos,
          retain: true
        }
    })

    mqttClient.on('connect', function (err) {
        debug('Connection established to MQTT server')
        let topic = CONFIG.topic + '#'
        mqttClient.subscribe(topic)
        mqttClient.subscribe('homeassistant/status')
        mqttClient.subscribe('hass/status')
        mqttClient.publish(CONFIG.topic + 'proxy/LWT', 'online', { qos: CONFIG.qos, retain: true });
        initDevices(configDevices, mqttClient)
    })

    mqttClient.on('reconnect', function (error) {
        if (mqttClient.connected) {
            debug('Connection to MQTT server lost. Attempting to reconnect...')
        } else {
            debug('Unable to connect to MQTT server')
        }
    })

    mqttClient.on('error', function (error) {
        debug('Unable to connect to MQTT server', error)
    })

    mqttClient.on('message', function (topic, message) {
        try {
            message = message.toString()
            if (topic === 'homeassistant/status' || topic === 'hass/status' ) {
                debug('Home Assistant state topic '+topic+' received message: '+message)
                if (message === 'online') {
                    republishDevices()
                }
            } else if (topic.startsWith(CONFIG.topic)) {
                // Basis-Topic (auch mehrstufig, z. B. 'home/tuya/') abschneiden, Rest:
                // <gerät>/<command> | <gerät>/dps/command | <gerät>/dps/<key>/command
                const splitTopic = topic.slice(CONFIG.topic.length).split('/')
                const topicLength = splitTopic.length
                const commandTopic = splitTopic[topicLength - 1]
                const deviceTopicLevel = splitTopic[0]
                if (!commandTopic.includes('command')) return

                // If it looks like a valid command topic try to process it
                debugCommand('Received MQTT message -> ', JSON.stringify({
                    topic: topic,
                    message: message
                }))

                // Use device topic level to find matching device
                const device = tuyaDevices.find(d => d.options.name === deviceTopicLevel || d.options.id === deviceTopicLevel)
                if (!device) {
                    debugCommand('No device found for topic '+topic)
                    return
                }
                switch (topicLength) {
                    case 2:
                        device.processCommand(message, commandTopic)
                        break;
                    case 3:
                        device.processDpsCommand(message)
                        break;
                    case 4:
                        const dpsKey = splitTopic[topicLength-2]
                        device.processDpsKeyCommand(message, dpsKey)
                        break;
                }
            }
        } catch (e) {
            debugError(e)
        }
    })
}

// Call the main code
main()
