# tuya-mqtt

# !!!! Important Note !!!!
This project is currently in maintainance mode.  No further enhancements to this project are planned and will not be planned for the future unless someone out there is interested in becoming the new maintainer.  Please do not open issues to request new features, new device support, etc, as they will likely be closed with no comment.  I will try to support existing functionality, but even this will likely be on a very limited basis.  If you are interested in maintaining this project, please post [here](https://github.com/rospogrigio/localtuya/issues/194).

I have decided to step away from this project as I've made the personal decision to rid myself of any Tuya Wifi based devices (I'm down to only 4 at this point, and they are all easy to replace or at least flash with Tasmota).  This decision was made due to the fact that Tuya continues to make it more and more difficult to control their devices locally.  While I don't blame them for this, these devices were only interesting to me because of this local control and thus I can no longer meet my personal goals with Tuya devices (at least the Wifi ones) so I will no longer be purchasing/using them going forward.

# About
This project is a bridge that allows locally controlling IOT devices manufactured by Tuya Inc., and sold under many different brands, via simple MQTT topics.  It effectively translate the Tuya protocol to easy to use topics.

Using this script requires obtaining the device ID and local keys for each of your devices after they are configured via the Tuya/Smart Life or other Tuya compatible app (there are many).  With this information it is possible to communicate locally with Tuya devices using Tuya protocol version 3.1 and 3.3 without using the Tuya Cloud service, however, getting the keys requires signing up for a Tuya IOT developer account or using one of several other alternative methods (such as dumping the memory of a Tuya based app running on Android).

To acquire keys for your device please see the instructions at the TuyAPI project (on which this script is based) available at the [TuyAPI GitHub site](https://github.com/codetheweb/tuyapi/blob/master/docs/SETUP.md).

**Acquiring device keys is outside the scope of this project!** Issues opened regarding acquiring keys will likely be closed without comment. Please verify that your device can be queried and controlled via tuya-cli before opening any issue.  If your device can't be controlled by tuya-cli then it cannot be used with this project.

**!!!!!!!!!! Important information regarding the 3.0 release !!!!!!!!!!**\
The 3.0.0 release (Oct 17th, 2020) is a major refactor of the tuya-mqtt project and, as such, is a breaking release for all users of previous versions.  Almost everything about the project is different, including configuration method, topic names, etc.  Upgrading users should carefully read the instructions below and assume they are starting over from scratch.

## Installation
Download this project to your system into any directory (example below uses /opt/tuya-mqtt) and install tuyapi from the same folder that the tuya-mqtt.js is in
```
// switch to opt directory
cd /opt

// clone this project
git clone https://github.com/TheAgentK/tuya-mqtt

// change directory to the project directory
cd tuya-mqtt

//installs this project along with codetheweb/tuyapi project
npm install
```

## Configuration
Tuya-mqtt has two different configuration files.  The first is config.json, a simple file which contains settings for connection to the MQTT broker.  The second is devices.conf, a JSON5 formatted file which defines the Tuya devices that the script should connect to and expose via MQTT.  This file uses the same basic format as the "tuya-cli wizard" outputs when used to acquire the device keys, so it can be used as the basis for your tuya-mqtt device configuration.

### Setting up config.json:
```
cp config.json.sample config.json
```
Edit config.json with your MQTT broker settings and save:
```
nano config.json 
```

#### TLS connection to the MQTT broker
For an encrypted connection use `config-sample.json` as template (`cp config-sample.json config.json`) or add `"mqtt_protocol": "mqtts"` to your config.json and set `port` to the broker's TLS port (default 8883 if `port` is omitted):
```
{
    "host": "mqtt.example.com",
    "port": 8883,
    "topic": "tuya/",
    "mqtt_user": "",
    "mqtt_pass": "",
    "mqtt_protocol": "mqtts"
}
```
The broker certificate is always verified and `host` must match the certificate's hostname. Certificates from public CAs (e.g. Let's Encrypt) work out of the box. For a private CA or self-signed certificate add `"mqtt_ca": "/path/to/ca.crt"` (PEM file). `"mqtt_reject_unauthorized": false` disables certificate verification and is meant for testing only.

### Setting up devices.conf:
If you use the "tuya-cli wizard" method to acquire your device keys you can leverage the output of this tool as the start of your devices.conf file.  tuya-cli is not a dependency of tuya-mqtt; run it on demand with `npx @tuyapi/cli wizard` (or install it globally with `npm install -g @tuyapi/cli`).  Otherwise, you want to create a file using a formate like this:
```
[
  {
    name: 'Tuya Device 1',
    id: '86435357d8b123456789',
    key: '8b2a69c9876543210'
  },
  {
    name: 'Tuya Device 2',
    id: 'eb532eea7d12345678abc',
    key: '899810012345678'
  }
]
```
Note that, because the format is JSON5, which is a superset of JSON, you can use standard, strict JSON syntax, or the more forgiving JSON5 format, or even mix and match in the same file.

By default tuya-mqtt will attempt to find the device and automatically detect the Tuya protocol version, however, this only works if the system running tuya-mqtt is on the same network/subnet as the devices being controlled.  If this is not the case, or if automatic detection fails for some other reason, it is possible to specify the IP address and protocol manually by adding the "ip:" property to the devices.conf file.  Note that if the IP address is specified manually it is required to also manually specify the protocol version using the "version:" parameter as either "3.1" or "3.3".  The easiest way to determine the protocol version is to try controlling the device with tuya-cli and try each version to see which one works.

While the above syntax may be enough to create a working tuya-mqtt install with raw DPS values accessible via DPS topics, the full functionality of tuya-mqtt 3.0 is only unlocked by configuring device types to get.  Please see the full [DEVICES](docs/DEVICES.md) documentation for details.

### Starting tuya-mqtt
```
node tuya-mqtt.js
```
To enable debugging output (required when opening an issue):
```
DEBUG=tuya-mqtt:* tuya-mqtt.js
```

### Updating devices.conf with new and/or changed devices:
After adding or changing devices to your Tuya account the devices.conf file can be automatically updated with all new devices and name/key changes by using the merge-devices.js script.  Create a file named new-devices.conf with the new "tuya-cli wizard" output then run ```node merge-devices.js```.  A dated backup of the original devices.conf file will be created automatically before changes are made.  Devices are only added and updated, never removed.  The resulting devices.conf file will be neatly formatted and sorted alphabetically by device name.

To prevent device entries from being updated by the merge script, add property "allowMerge: false" to the device definition in the devices.conf file.

## Container (Podman/Docker)
tuya-mqtt can run as a hardened container (unprivileged UID 10003, read-only root filesystem, all capabilities dropped, no exposed ports). Configuration and device keys are **not** baked into the image; `config.json` and `devices.conf` are mounted read-only at runtime.

### Build and start
```
podman compose build
podman compose up -d
```
After code changes, rebuild and restart in one step with `podman compose up -d --build`. `podman build -t localhost/tuya-mqtt:latest .` builds the same image.
The `build:` section lives in `docker-compose.override.yaml`, which compose loads automatically. `docker-compose.yaml` itself contains no `build:` and can be pasted into a Portainer web editor stack, which uses the locally built image (a web editor stack has no Dockerfile, so a build there fails).
Logs (stdout/stderr only, no log files):
```
podman logs -f tuya-mqtt
```
Stop (SIGTERM is handled, devices are disconnected cleanly):
```
podman compose down
```
The verbosity is controlled by `DEBUG` in `docker-compose.yaml` (default `tuya-mqtt:info,tuya-mqtt:error`, use `tuya-mqtt:*` for full debugging output).

| Namespace | Content |
|---|---|
| `tuya-mqtt:info` | MQTT connection, and one line each time a device becomes reachable or not reachable (with the reason, e.g. `EHOSTUNREACH`) |
| `tuya-mqtt:error` | Real errors: unresolvable hostname (logged once), failed commands or queries, invalid values |
| `tuya-mqtt:connection` | Every single connection attempt, missed heartbeats, socket errors. A light switched off at the wall switch is a normal state, so this is off by default. |
| `tuya-mqtt:tuyapi`, `:state`, `:command`, `:discovery`, … | Detailed debugging output |

### Config files and permissions
`docker-compose.yaml` mounts `./config.json` and `./devices.conf` (a symlink is resolved) read-only to `/app`. Both contain secrets (MQTT password, device keys), so keep them out of git and restrict access (e.g. `chmod 600`). The container runs as UID 10003, which must be able to read them:
- rootful Podman/Docker: `chown 10003 config.json devices.conf` or a group-readable file with a group the container gets via `group_add`
- rootless Podman: uncomment `userns_mode: "keep-id:uid=10003,gid=10003"` in `docker-compose.yaml`; your host user is then mapped to UID 10003 and the files stay unchanged

The root filesystem is read-only; only `/tmp` is writable (tmpfs). tuya-mqtt itself does not write any files. `merge-devices.js` writes `devices.conf` and is meant to be run locally, not in the container.

Device hostnames in `devices.conf` are resolved with the host's DNS servers (and, with Podman, the host's `/etc/hosts`). The host's search domain is **not** passed into the container, so short hostnames only resolve if the search domain is set via `dns_search:` in `docker-compose.yaml` (alternatively use fully qualified names in `devices.conf`). mDNS/LLMNR names (e.g. `*.local`) do not resolve in the default bridge network. Devices without an `ip` entry require UDP broadcast discovery, which needs `network_mode: host`.

### Environment variables
All settings from `config.json` can be overridden by environment variables (precedence: environment variable > config file > default). If `host` and `topic` are provided via environment, `config.json` is optional. Non-secret settings may go into `environment:` in `docker-compose.yaml`.

| Variable | config.json key | Default |
|---|---|---|
| `TUYA_MQTT_CONFIG` | – (path to config file) | `config.json` next to `tuya-mqtt.js` |
| `TUYA_MQTT_DEVICES` | – (path to devices file) | `./devices.conf` (relative to working directory) |
| `TUYA_MQTT_HOST` | `host` | required |
| `TUYA_MQTT_PORT` | `port` | `1883` |
| `TUYA_MQTT_TOPIC` | `topic` | required |
| `TUYA_MQTT_USER` | `mqtt_user` | – |
| `TUYA_MQTT_PASS` | `mqtt_pass` | – |
| `TUYA_MQTT_QOS` | `qos` | `1` |
| `TUYA_MQTT_RETAIN` | `retain` (`true`/`false`), only used for the Home Assistant topics of RGBTW lights (`ha_state`, `brightness_state`, `color_mode_state`) | `false` |
| `TUYA_MQTT_PROTOCOL` | `mqtt_protocol` (`mqtt`/`mqtts`) | `mqtt` |
| `TUYA_MQTT_CA` | `mqtt_ca` (path to CA file, PEM) | Node's built-in CAs |
| `TUYA_MQTT_REJECT_UNAUTHORIZED` | `mqtt_reject_unauthorized` (`true`/`false`) | `true` |
| `DEBUG` | – | `tuya-mqtt:info,tuya-mqtt:error` (image) |

Credentials should stay in the mounted `config.json`: environment variables are visible via `podman inspect`.

### Autostart
`restart: always` is sufficient with rootful Podman. With rootless Podman additionally enable lingering and the restart service for your user:
```
loginctl enable-linger $USER
systemctl --user enable --now podman-restart.service
```

### Usage Overview
Tuya devices work by mapping device functions to various values stored in data points (referred to as DPS values) which are referenced via an index number, referred to as the DPS key.  For example, a simple on/off switch may have a single DPS value, stored in DPS kep 1 (DPS1).  This value is likely to have a setting of true/false representing the on/off state of the device.  The device state can be read via DPS1, and, for values that can be changed (some DPS values are read-only), sending true/false to DPS1 will turn the device on/off.  A simple dimmer might have the same DPS1 value, but an additional DPS2 value from 1-255 representing the state of the dimmer.  More complex devices use more DPS keys with various values representing the states and control functions of the device.

The tuya-mqtt script provides access to these DPS keys and their values via MQTT, allowing any tool that can use MQTT to monitor and control these devices via a local network connection.  In addition to providing access to the raw DPS data, there is also a template engine that allows those DPS values to be mapped to device specific topics, called "friendly topics", allowing for consistent mapping even between devices that use different DPS keys for the same functions.  These friendly topics also support various transforms and other functions that make it easier for other devices to communicate with Tuya devices without a detailed understanding of the data formats Tuya devices use.

### MQTT Topic Overview
The top level topics are created using the device name or ID as the primary identifier.  If the device name is available, it will be converted to lowercase and any spaces replace with underscores('_') characters so, for example, if the device as the name "Kitchen Table", the top level topic would be:
```
tuya/kitchen_table/
```
If the device name was not available in the devices.conf file, tuya-mqtt falls back to using the device ID for the top level topic:
```
tuya/86435357d8b123456789/
```
All additional state/command topics are then built below this level. You can view the connectivity status of the device using the status topic, which reports online/offline based on whether tuya-mqtt has an active connection to the device or not.  The script monitors both the device socket connection for errors and also device heartbeats, to report proper status. 
```
tuya/kitchen_table/state --> online/offline
```
You can also trigger the device to send an immediate update of all known device DPS topics by sending the message "get-states" to the command topic (this topic exist for all devices):
```
tuya/kitchen_table/command <-- get-states
```
As noted above, tuya-mqtt supports two distinct topic types for interfacing with and controlling devices. For all devices, the DPS topics are always published and commands are accepted, however, friendly topics are the generally recommended approach but require you to use a pre-defined device template or create a customer template for your device when using the generic device.

If you do create a template for your device, please feel free to share it with the community as adding additional pre-defined devices is desired for future versions of tuya-mqtt.  There is a templates section of the project that you can submit a PR for your templates.

If you would like to use the raw DPS topics, please jump to the [DPS topics](#dps-topics) section of this document.

## Friendly Topics
Friendly topics are only available when using a pre-defined device template or, for the generic device, when you have defined a custom template for your device.  Friendly topics use the tuya-mqtt templating engine to map raw Tuya DPS key values to easy to consume topics and transform the data where needed.

Another advantage of friendly topics is that not all devices respond to schema requests (i.e. a request to report all DPS topics the device uses).  Because of this, it's not always possible for tuya-mqtt to know which DPS topics to acquire state information from during initial startup.  With a defined template the required DPS keys for each friendly topic are configured and tuya-mqtt will always query these DPS key values during initial connection to the device and report their state appropriately.

For more details on using friendly topics, please read the [DEVICES](docs/DEVICES.md) documentation which discusses how to configure supported devices or define a custom template.

### Home Assistant discovery
The pre-defined devices (switch, dimmer, RGBTW light) send Home Assistant MQTT discovery messages to `homeassistant/<component>/<id>/config`. tuya-mqtt reports on/off states in lowercase (`on`/`off`), while Home Assistant expects `ON`/`OFF` by default and compares case-sensitively. The discovery data therefore sets `payload_on: "on"` and `payload_off: "off"`; otherwise Home Assistant shows the state as "unknown". Discovery messages are not retained: they are sent when a device connects and after `homeassistant/status` reports `online`.

For RGBTW lights, a few additional topics exist only for Home Assistant (all existing friendly topics stay unchanged, e.g. for FHEM or openHAB):
```
tuya/<name>/brightness_state    --> 0-100, white brightness in mode "white", otherwise color brightness
tuya/<name>/brightness_command  <-- 0-100, forwarded to white_brightness_command or color_brightness_command depending on the current mode
tuya/<name>/color_mode_state    --> "color_temp" in mode "white", otherwise "hs" (only for lights with color temperature)
```
The discovery uses `brightness_state`/`brightness_command` for the brightness slider and `color_mode_state` as `color_mode_state_topic`, so Home Assistant shows the color temperature mode while the light is in white mode. `hs_state` is only published in colour/scene mode; `hsb_state`, `color_brightness_state` and `white_brightness_state` are published as before. Color temperature is still reported in mireds (`min_mireds`/`max_mireds`). The removed Home Assistant option `white_value_*` is no longer part of the discovery.

RGBTW lights are often cut off from power by a wall switch. To show such a light as "off" in Home Assistant instead of "unavailable", the light discovery uses its own state topic and the proxy's availability:
```
tuya/<name>/ha_state  --> on/off, same value as state while the light is connected, "off" while it is not reachable
tuya/proxy/LWT        --> online/offline (retained last will of tuya-mqtt)
```
- `state_topic` is `tuya/<name>/ha_state`. It is sent together with every `state` update while the light is connected, and `off` is sent immediately when the connection is lost (disconnect, missed heartbeats).
- `availability_topic` is `tuya/proxy/LWT`, so Home Assistant shows "unavailable" only if tuya-mqtt itself is gone.
- `ha_state`, `brightness_state` and `color_mode_state` are only read by Home Assistant and are published retained if `retain` is `true` in `config.json` (`TUYA_MQTT_RETAIN`), so Home Assistant gets them immediately after its own restart. All other topics stay non-retained.
- On startup, tuya-mqtt waits 10 seconds and then sends the discovery, `status offline` and `ha_state off` for every light that is not yet connected (`status online` follows as usual once the light connects); the same happens for disconnected lights after `homeassistant/status` reports `online`. This requires `dpsPower` and the other DPS values to be configured in `devices.conf`, because the automatic detection needs a connected light. Without them, the discovery is sent after the first connect.
- Commands for a light that is not connected are ignored (debug log only), `ha_state` stays `off`.
- After power is restored, most lights start with their default brightness. tuya-mqtt therefore remembers the last mode and, depending on it, white brightness/color temperature or color when the connection is lost, and sends them back to the light in a single command right after it reconnects (before discovery and state sync). The on/off state is not restored, scene mode is not restored. This only works for lights that were connected since tuya-mqtt started. Disable with `restoreOnReconnect: false` in `devices.conf`. If the light supports a "power-off memory" setting (Smart Life app), using it is even faster because the light restores its state by itself.
- To notice a re-powered light quickly, RGBTW lights retry the connection 0.5 seconds after a failed attempt instead of 5 (`reconnectDelay` in `devices.conf`, in seconds, minimum 0.5) and check the new connection after 300 ms instead of 1 second. A pending connection attempt is sent the moment the light shows up on the network, so only the pauses between attempts cost time. If the light refuses the connection (it is on the network, but its Tuya service is still starting), the next attempt follows after 300 ms. tuya-mqtt never runs more than one connection attempt per device at a time.
- If the device's hostname cannot be resolved (`ENOTFOUND`/`EAI_AGAIN`, e.g. the DNS entry of an unpowered light was removed), tuya-mqtt retries every 5 seconds (or `reconnectDelay`, if larger) and logs only the first DNS error until the device connects again. A fixed IP address in `devices.conf` avoids this entirely.
- State queries (`get`) are only sent to connected devices and time out after 3 seconds; commands to a disconnected device are discarded and logged. tuyapi would otherwise open its own connection in parallel, and a query interrupted by a disconnect would never finish and leave the device without state updates.
- To notice a light that lost power quickly, RGBTW lights send a heartbeat every 3 seconds instead of 10 (`heartbeatInterval` in `devices.conf`, in seconds, minimum 2, also available for all other device types). Without an answer within 2 seconds the connection is dropped, so a powered-off light is reported `off` after at most about 5 seconds. A single lost heartbeat (e.g. a Wi-Fi hiccup) also drops the connection; it is re-established right away, but Home Assistant shows the light as "off" for that moment. Increase `heartbeatInterval` if this happens too often.
- Measured with a typical light switched on at the wall: it announces itself on the network after about 2.4 s, first refuses connections and accepts them at the latest about 2 s later. The UDP broadcasts of the light only start after that, so listening for them would not be faster.
- Additionally, a diagnostic binary sensor "Strom" (`homeassistant/binary_sensor/<id>_power/config`, `device_class: power`) shows whether the light is powered, based on `tuya/<name>/status` (`online`/`offline`).

`state`, `status` and all other topics are unchanged (e.g. for FHEM), except that `status offline` is now also sent on startup for RGBTW lights that are not reachable.

Devices are created only once, on the first connection to the MQTT broker. After a reconnect to the broker, tuya-mqtt only publishes `proxy/LWT online` again and keeps the existing device connections.

## DPS Topics
Controlling devices directly via DPS topics requires enough knowledge of the device to know which topics accept what values.  Described below are two different methods for interfacing with DPS values, the JSON DPS topic, and the individual DPS key topics.

### DPS JSON topic
The JSON DPS topic allows controlling Tuya devices by sending Tuya native style JSON messages to the command topic, and by monitoring for Tuya style JSON replies on the state topic.  You can get more details on this format by reading the [TuyAPI documentation](https://codetheweb.github.io/tuyapi/index.html), but, for example, to turn off a dimmer switch you could issue a MQTT message containing the JSON value ```{dps: 1, set: false}``` to the DPS/command topic for the device.  If you wanted to turn the dimmer on, and set brightness to 50%, you could issue separate messages ```{dps: 1, set: true}``` and then ```{dps: 2, set: 128}```, or, the Tuya JSON protocol also allows setting multiple values in a single set command using the format ```{'multiple': true, 'data': {'1': true, '2': 128}}```.  JSON state and commands should use the DPS/state and DPS/command topics respectively.  Below is an example of the topics:
```
tuya/dimmer_device/DPS/state
tuya/dimmer_device/DPS/command
```
### DPS Key topics
In addition to the JSON DPS topic, it's also possible to use the DPS key topics.  DPS key topics allow you to monitor and send simple bool/number/string values directly to DPS keys without having to use the Tuya JSON format, the conversion to Tuya JSON is handled by tuya-mqtt.  Using the example from above, turning on the dimmer and setting brightness to 50% you would simply issue the message "true" to DPS/1/command and the message "128" to DPS/2/command.
```
tuya/dimmer_device/DPS/1/state    --> true/false for on/off state
tuya/dimmer_device/DPS/2/command  <-- 1-255 for brightness state
tuya/dimmer_device/DPS/1/state    --> accept true/false for turning device on/off
tuya/dimmer_device/DPS/2/command  <-- accepts 1-255 for controlling brightness level
```
**!!! Important Note !!!**
When sending commands directly to DPS values there are no limitation on what values are sent as tuya-mqtt has no way to know what are valid vs invalid for any given DPS key.  Sending values that are out-of-range or of different types than the DPS key expects can cause unpredictable behavior of your device, from causing timeouts, to reboots, to hanging the device.  While I've never seen a device fail to recover after a restart, please keep this in mind when sending commands to your device.

## Issues
Not all Tuya protocols are supported.  For example, some devices use protocol 3.2 which currently remains unsupported by the TuyAPI project due to lack of enough information to reverse engineer the protocol.  If you are unable to control your devices with tuya-mqtt please verify that you can query and control them with tuya-cli first.  If tuya-cli works, then this script should also work, if it doesn't then this script will not work either.

## Integration with other Home Automation tools
openHAB examples are [here](docs/openHAB.md).

## Contributors
- [TheAgentK](https://github.com/TheAgentK)
- [tsightler](https://github.com/tsightler)
- [Tycale](https://github.com/Tycale)
- [crashdummymch](https://github.com/crashdummymch)
- [GadgetAngel](https://github.com/GadgetAngel)
- [dkrahmer](https://github.com/dkrahmer)

## Related Projects:
- https://github.com/codetheweb/tuyapi
- https://github.com/unparagoned/njsTuya
- https://github.com/clach04/python-tuya
- https://github.com/Marcus-L/m4rcus.TuyaCore
- Specs: https://docs.tuya.com/en/cloudapi/cloud_access.html

[![forthebadge](https://forthebadge.com/images/badges/made-with-javascript.svg)](https://forthebadge.com)
[![forthebadge](https://forthebadge.com/images/badges/built-with-love.svg)](https://forthebadge.com)
