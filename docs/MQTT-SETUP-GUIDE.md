# Posterrama and Home Assistant (MQTT)

Operate your screens from Home Assistant: switch modes, skip a poster, change settings and see what is on.
Home Assistant finds every screen by itself, over MQTT.

1. [Set it up](#set-it-up)
2. [What your entities are called](#what-your-entities-are-called)
3. [All entities](#all-entities)
4. [Examples](#examples)
5. [Without Home Assistant](#without-home-assistant)
6. [Settings](#settings)
7. [When something does not work](#when-something-does-not-work)
8. [Questions](#questions)

## Set it up

You need Home Assistant with an MQTT broker, such as the Mosquitto add-on, and a login for that broker.
For the Mosquitto add-on, any Home Assistant user works; one of its own, such as `posterrama`, is best.

1. In Home Assistant, install and start the **Mosquitto broker** add-on and add the **MQTT** integration
   (Settings → Devices & services).
2. In Posterrama, open `http://your-posterrama-ip:4000/admin`, go to **System → Home Assistant** and turn on
   **Connect to Home Assistant**.
3. Fill in the address of the broker (the address of Home Assistant), port `1883`, the username and the
   password. **Try the connection** tells whether it works. Save.
4. In Home Assistant, every screen now appears under Settings → Devices & services → MQTT → Devices, with
   "Posterrama" as manufacturer.

## A dashboard with your posters

**Make a dashboard** on the same page gives you, for every screen, its poster from edge to edge with a cinema
ticket below it: the title, and buttons to go back, pause, go on, choose what the screen shows and switch it on
or off. It only uses cards that Home Assistant has itself.

In Home Assistant, open your dashboard and choose **Edit**, add a section, edit it, choose **Edit in YAML** in
its menu and replace everything there. The names of your screens are drawn on the tickets, so make the dashboard again
after you rename or add one. New entities of an update are in Home Assistant by themselves.

Rather have every control in a plain list? Choose that under **What it looks like**.

## What your entities are called

An entity name is what it does, followed by a short code for the screen:

```
select.mode_select_ab12cd34
       └── what ──┘ └screen┘
```

The code is the first 8 characters of the device ID. You find it in the sensor **Device ID** of the screen in
Home Assistant. Every example below uses the made-up codes `ab12cd34` (living room) and `ef56ab78` (bedroom):
replace them with yours. Names that you changed in Home Assistant stay as you made them.

**Entities come and go with the mode.** The Wallart entities exist while the screen shows Wallart, and so on.
After switching the mode in an automation, wait a few seconds before you use them, as the examples do.

## All entities

Add the code of your screen to each name.

### Always

| Entity                                                                                                                                                                                                                                                                      | What it does                                                                                        |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `select.mode_select`                                                                                                                                                                                                                                                        | `screensaver`, `wallart` or `cinema`                                                                |
| `switch.power_toggle`                                                                                                                                                                                                                                                       | On or off, also by its on and off times                                                             |
| `button.power_off`, `button.power_on`                                                                                                                                                                                                                                       | The same as buttons; "on" exists while it is off                                                    |
| `button.mgmt_reload`                                                                                                                                                                                                                                                        | Load the page on the screen again                                                                   |
| `button.mgmt_reset`                                                                                                                                                                                                                                                         | Reset the screen                                                                                    |
| `switch.filmnight_toggle`                                                                                                                                                                                                                                                   | Film night, for all screens that take part. Only on the screens that are chosen for it in the admin |
| `camera.camera_preview`                                                                                                                                                                                                                                                     | The poster that is on now                                                                           |
| `sensor.media_title`, `sensor.media_year`, `sensor.media_rating`, `sensor.media_runtime`, `sensor.media_genres`, `sensor.media_contentrating`, `sensor.media_tagline`, `sensor.media_details` (the main facts in one line), `sensor.media_playback` (`playing` or `paused`) | About the title that is on now                                                                      |
| `sensor.device_status`, `sensor.device_wsstatus`, `sensor.device_mode`, `sensor.device_id`, `sensor.device_location`, `sensor.device_resolution`, `sensor.device_clienttype`, `sensor.device_useragent`                                                                     | About the screen                                                                                    |

### Screensaver

| Entity                                                                                                                                            | Values                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `button.playback_pause`, `button.playback_resume`, `button.playback_toggle`                                                                       | Pause and continue                                                       |
| `button.playback_next`, `button.playback_previous`                                                                                                | Another title                                                            |
| `button.pin_current`, `button.pin_unpin`                                                                                                          | Keep this title on (screensaver); "unpin" exists while one is pinned     |
| `switch.settings_showclock`                                                                                                                       | Clock                                                                    |
| `switch.settings_showmetadata`                                                                                                                    | Title and details                                                        |
| `switch.settings_showlogo`                                                                                                                        | Logo of the title                                                        |
| `switch.settings_showrottentomatoes`                                                                                                              | Rotten Tomatoes score                                                    |
| `number.settings_transitioninterval`                                                                                                              | 5 to 300 seconds                                                         |
| `select.settings_transitioneffect`                                                                                                                | `slide`, `kenburns`, `travel`, `fade`                                    |
| `select.settings_clockformat`                                                                                                                     | `12h`, `24h`                                                             |
| `number.settings_uiscaling_global`, `number.settings_uiscaling_content`, `number.settings_uiscaling_clearlogo`, `number.settings_uiscaling_clock` | 50 to 200%                                                               |
| `select.settings_screensavermode_design`                                                                                                          | `title`, `wide`, `time`, `classic`                                       |
| `select.settings_screensavermode_orientation`                                                                                                     | `auto`, `portrait`, `landscape`, `portrait-flipped`, `landscape-flipped` |

### Wallart

| Entity                                        | Values                                                                                                                                                                   |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `select.settings_wallartmode_density`         | `low`, `medium`, `high`, `ludicrous`                                                                                                                                     |
| `select.settings_wallartmode_layout`          | `classic`, `hero-grid`, `film-cards`                                                                                                                                     |
| `select.settings_wallartmode_animationtype`   | `random`, `fade`, `slideLeft`, `slideUp`, `zoom`, `flip`, `staggered`, `ripple`, `scanline`, `parallax`, `parallaxDepth`, `neonPulse`, `chromaticShift`, `mosaicShatter` |
| `number.settings_wallartmode_refreshrate`     | 1 to 10; a higher number changes posters more often                                                                                                                      |
| `number.settings_wallartmode_randomness`      | 0 to 10                                                                                                                                                                  |
| `switch.settings_wallartmode_ambientgradient` | Colour over the posters                                                                                                                                                  |
| `switch.settings_wallartmode_gamesonly`       | Only games                                                                                                                                                               |
| `select.settings_wallartmode_heroside`        | `left`, `right`; with `hero-grid`                                                                                                                                        |
| `number.settings_wallartmode_herorotation`    | 1 to 60 minutes; with `hero-grid`                                                                                                                                        |
| `number.settings_wallartmode_biastoambiance`  | 0 is off, 100 is on; with `hero-grid`                                                                                                                                    |
| `select.settings_wallartmode_orientation`     | `auto`, `portrait`, `landscape`, `portrait-flipped`, `landscape-flipped`                                                                                                 |

### Cinema

| Entity                                                                                                                                                                                                              | Values                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `select.settings_cinema_design`                                                                                                                                                                                     | `lightbox`, `premiere`, `scene`, `museum`, `classic`                                                                                                                                         |
| `select.settings_cinema_orientation`                                                                                                                                                                                | `auto`, `portrait`, `portrait-flipped`, `landscape`, `landscape-flipped`                                                                                                                     |
| `switch.settings_cinema_header_enabled`                                                                                                                                                                             | Text above the poster                                                                                                                                                                        |
| `select.settings_cinema_header_text`                                                                                                                                                                                | `Now Playing`, `Coming Soon`, `Highly Rated`, `Late Night Feature`, `Weekend Matinee`, `New Arrival`, `4K Ultra HD`, `Home Cinema`, `Feature Presentation`, `Super Cool`, and your own texts |
| `switch.settings_cinema_footer_enabled`                                                                                                                                                                             | Bar below the poster                                                                                                                                                                         |
| `select.settings_cinema_footer_type`                                                                                                                                                                                | `marquee`, `metadata`, `tagline`                                                                                                                                                             |
| `select.settings_cinema_footer_marqueetext`                                                                                                                                                                         | The same texts as the header                                                                                                                                                                 |
| `switch.settings_cinema_footer_taglinemarquee`                                                                                                                                                                      | Let the tagline scroll                                                                                                                                                                       |
| `switch.settings_cinema_ambilight_enabled`                                                                                                                                                                          | Glow in the colours of the poster                                                                                                                                                            |
| `number.settings_cinema_ambilight_strength`                                                                                                                                                                         | 0 to 100%                                                                                                                                                                                    |
| `select.settings_cinema_nowplaying_priority`                                                                                                                                                                        | `global`, `first`, `random`, `user`                                                                                                                                                          |
| `select.settings_cinema_nowplaying_filteruser`                                                                                                                                                                      | `global`, or one of your users                                                                                                                                                               |
| `select.settings_cinema_nowplaying_sourcepreference`                                                                                                                                                                | `auto`, `plex`, `jellyfin`                                                                                                                                                                   |
| `text.settings_cinema_pinnedmediakey`, `button.settings_cinema_pinnedmediakey_clear`                                                                                                                                | One title that stays on                                                                                                                                                                      |
| `switch.settings_cinema_metadata_specs_showresolution`, `switch.settings_cinema_metadata_specs_showaudio`, `switch.settings_cinema_metadata_specs_showaspectratio`, `switch.settings_cinema_metadata_specs_showhdr` | Which details to show                                                                                                                                                                        |
| `select.settings_cinema_metadata_specs_style`                                                                                                                                                                       | `icons-text`, `glass`                                                                                                                                                                        |
| `select.settings_cinema_poster_cinematictransitions_selectionmode`                                                                                                                                                  | `random`, `sequential`, `smart`, `single`                                                                                                                                                    |
| `select.settings_cinema_poster_cinematictransitions_singletransition`                                                                                                                                               | The transition for `single`                                                                                                                                                                  |
| `switch.settings_cinema_poster_cinematictransitions_enabled_…`                                                                                                                                                      | One for every transition                                                                                                                                                                     |

The letters of the header and footer have settings of their own, in entities that start with
`settings_cinema_header_typography_` and `settings_cinema_footer_typography_`: font, size, colour, shadow and,
for the header, effects.

Home Assistant reads `none` as "no value". An option that is called "none" in Posterrama is `off` there.

## Examples

### Cinema in the evening

```yaml
automation:
    - alias: Cinema in the evening
      triggers:
          - trigger: time
            at: '20:00:00'
      actions:
          - action: select.select_option
            target:
                entity_id: select.mode_select_ab12cd34
            data:
                option: cinema
          # The Cinema entities appear when the screen has switched
          - delay: '00:00:10'
          - action: select.select_option
            target:
                entity_id: select.settings_cinema_header_text_ab12cd34
            data:
                option: Feature Presentation
          - action: switch.turn_on
            target:
                entity_id:
                    - switch.settings_cinema_header_enabled_ab12cd34
                    - switch.settings_cinema_ambilight_enabled_ab12cd34
          - action: number.set_value
            target:
                entity_id: number.settings_cinema_ambilight_strength_ab12cd34
            data:
                value: 80
```

### A calm wall at night

```yaml
automation:
    - alias: A calm wall at night
      triggers:
          - trigger: time
            at: '23:00:00'
      actions:
          - action: select.select_option
            target:
                entity_id: select.mode_select_ab12cd34
            data:
                option: wallart
          - delay: '00:00:10'
          - action: select.select_option
            target:
                entity_id: select.settings_wallartmode_density_ab12cd34
            data:
                option: low
          - action: number.set_value
            target:
                entity_id: number.settings_wallartmode_refreshrate_ab12cd34
            data:
                value: 2
```

### Screens off when nobody is home

```yaml
automation:
    - alias: Screens follow who is home
      triggers:
          - trigger: state
            entity_id: binary_sensor.somebody_home
            to: 'off'
            for: '00:30:00'
            id: gone
          - trigger: state
            entity_id: binary_sensor.somebody_home
            to: 'on'
            id: back
      actions:
          - choose:
                - conditions:
                      - condition: trigger
                        id: gone
                  sequence:
                      - action: switch.turn_off
                        target:
                            entity_id:
                                - switch.power_toggle_ab12cd34
                                - switch.power_toggle_ef56ab78
                - conditions:
                      - condition: trigger
                        id: back
                  sequence:
                      - action: switch.turn_on
                        target:
                            entity_id:
                                - switch.power_toggle_ab12cd34
                                - switch.power_toggle_ef56ab78
```

`binary_sensor.somebody_home` is made up: use a sensor of your own.

### Pause every screen

```yaml
script:
    pause_all_screens:
        alias: Pause every screen
        sequence:
            - action: button.press
              target:
                  entity_id:
                      - button.playback_pause_ab12cd34
                      - button.playback_pause_ef56ab78
```

### Family evening

Which titles a screen shows cannot be changed over MQTT. Choose genres and ratings in the admin panel, under
**Library**. What does work is one title that stays on: pin it on a screensaver, or press
`button.playback_pause` on a cinema screen or a wall.

```yaml
automation:
    - alias: Keep this title on
      triggers:
          - trigger: state
            entity_id: input_boolean.family_evening
            to: 'on'
      actions:
          - action: button.press
            target:
                entity_id: button.pin_current_ab12cd34
```

### Cards for a dashboard

```yaml
type: picture-entity
entity: camera.camera_preview_ab12cd34
camera_view: live
show_state: false
name: Now showing
```

```yaml
type: entities
title: Living room
entities:
    - entity: switch.power_toggle_ab12cd34
    - entity: select.mode_select_ab12cd34
    - entity: button.playback_previous_ab12cd34
    - entity: button.playback_next_ab12cd34
    - entity: number.settings_transitioninterval_ab12cd34
    - entity: switch.settings_showclock_ab12cd34
    - entity: sensor.media_title_ab12cd34
```

## Without Home Assistant

Any MQTT program can operate the screens. Commands always work, whatever the mode is. In topics the device ID
is written in full, and capitals count. A number or choice that Home Assistant does not offer is not taken.

| Topic                                          | Meaning                                |
| ---------------------------------------------- | -------------------------------------- |
| `posterrama/device/<device id>/command/<what>` | Command for one screen                 |
| `posterrama/broadcast/command/<what>`          | Command for all screens                |
| `posterrama/device/<device id>/state`          | Everything about the screen, as JSON   |
| `posterrama/device/<device id>/availability`   | `online` or `offline`                  |
| `posterrama/device/<device id>/camera`         | Current poster, as base64              |
| `posterrama/device/<device id>/camera/state`   | Address of the current poster, as JSON |

```bash
# All screens to Wallart
mosquitto_pub -h 192.168.1.10 -u posterrama -P your-password \
    -t 'posterrama/broadcast/command/mode_select' -m 'wallart'

# Next title on one screen
mosquitto_pub -h 192.168.1.10 -u posterrama -P your-password \
    -t 'posterrama/device/ab12cd34-0000-4000-8000-000000000001/command/playback_next' -m '{}'

# Switches take ON and OFF
mosquitto_pub -h 192.168.1.10 -u posterrama -P your-password \
    -t 'posterrama/broadcast/command/settings_showClock' -m 'ON'
```

## Settings

The admin panel has the common ones. The others are in the `mqtt` part of `config.json`; restart Posterrama
after changing that file.

| Setting                 | Default         | Meaning                                                                                    |
| ----------------------- | --------------- | ------------------------------------------------------------------------------------------ |
| `enabled`               | -               | Turns the connection on                                                                    |
| `broker.host`           | -               | Address of the broker. `mqtts://address` uses TLS                                          |
| `broker.port`           | `1883`          | Port `8883` uses TLS                                                                       |
| `broker.tls`            | `false`         | Use TLS on another port                                                                    |
| `broker.username`       | -               | Leave empty for a broker without a login                                                   |
| `broker.password`       | -               | Goes before `broker.passwordEnvVar`                                                        |
| `broker.passwordEnvVar` | `MQTT_PASSWORD` | Name of a variable in `.env` that holds the password, to keep it out of `config.json`      |
| `discovery.enabled`     | `true`          | Screens appear in Home Assistant by themselves                                             |
| `discovery.prefix`      | `homeassistant` | The discovery prefix of Home Assistant, when you changed it there                          |
| `topicPrefix`           | `posterrama`    | First part of all other topics. Use another one for a second Posterrama on the same broker |
| `publishInterval`       | `30`            | Seconds between regular updates. Changes are sent at once                                  |
| `externalUrl`           | -               | Address for Home Assistant, instead of "Address from outside" or that of the server        |
| `availability.enabled`  | `true`          | Shows screens as unavailable when they are gone                                            |
| `availability.timeout`  | `60`            | Seconds without a sign of life before that happens                                         |

## When something does not work

**It does not connect.** Use **Try the connection** under System → Home Assistant. "Nothing answers" means a
wrong address or port, a broker that is not running, or a firewall. A refused login means a wrong username or
password. From the machine that runs Posterrama you can check the broker itself:

```bash
mosquitto_sub -h 192.168.1.10 -u posterrama -P your-password -t 'posterrama/#' -v
```

**A screen does not appear.** It has to be in the list under **Screens** in the admin panel. Press **Send
again** under System → Home Assistant to announce every screen again. Check that the MQTT integration in Home
Assistant is set up, and that its discovery prefix is `homeassistant` or the same as `discovery.prefix`.

**An entity is missing.** It belongs to another mode; see
[what your entities are called](#what-your-entities-are-called).

**Entities are unavailable.** The screen is off or not connected, or Posterrama is not running. When a screen
goes back and forth, raise `availability.timeout`.

**Old entities stay behind.** On the machine that runs Posterrama, in its folder:
`node scripts/mqtt-cleanup-entities.js`.

**Looking further.** The log is under **System → Log**; search for "MQTT".

## Questions

**Do I need Home Assistant?** No. See [without Home Assistant](#without-home-assistant).

**Can I change the topics?** Yes, with `topicPrefix` and `discovery.prefix` in `config.json`. See
[settings](#settings). Entity names do not change with them. After changing `topicPrefix`, press **Send again**
so that Home Assistant uses the new topics.

**Can I run two Posterramas on one broker?** Yes. Screens have unique IDs, so their entities never collide.
Give the second one its own `topicPrefix` when a broadcast should reach only its own screens.

**Is the connection encrypted?** Only with TLS: use port `8883`, `mqtts://` or `broker.tls`. Without it, use a
broker in your own network. The certificate has to be trusted. If you made it yourself, start Posterrama with
the environment variable `NODE_EXTRA_CA_CERTS` set to the path of your certificate (with Docker: `-e`, not in `.env`),
and use an address that is named in the certificate.

**What happens when the broker is gone?** The screens keep working. Posterrama connects again by itself.
