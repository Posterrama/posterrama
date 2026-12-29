/**
 * Home Assistant Dashboard Template Generator
 *
 * Generates Lovelace dashboard YAML configurations for selected Posterrama devices.
 * Uses existing MQTT entities published via mqttBridge.
 */

const logger = require('./logger');
const { postersYaml } = require('./ha-posters');

class HADashboardGenerator {
    constructor() {
        this.version = '1.0.0';
    }

    /**
     * Generate dashboard YAML for selected devices
     * @param {Array} devices - Array of device objects to include
     * @param {{style?: string}} [options] - style "controls": a plain list with every control;
     *     otherwise posters with a cinema ticket
     * @returns {string} YAML configuration
     */
    generateDashboard(devices = [], { style } = {}) {
        logger.info('🏠 Generating Home Assistant section', {
            deviceCount: devices.length,
            style: style === 'controls' ? style : 'posters',
        });

        const lines = [
            '# Posterrama for Home Assistant',
            '# Open your dashboard, choose Edit, add a section, edit it, choose "Edit in YAML"',
            '# in its menu and replace everything there with this.',
        ];
        if (style !== 'controls') return [...lines, postersYaml(devices)].join('\n');

        lines.push(
            'type: grid',
            'cards:',
            '  - type: heading',
            '    heading: Posterrama',
            '    heading_style: title',
            ...devices.map(device => this._generateDeviceCard(device))
        );
        return lines.join('\n');
    }

    /**
     * Generate device card
     */
    _generateDeviceCard(device) {
        const deviceName = device.name || 'Unnamed Device';
        const deviceId = device.id || '';

        // Entity naming matches MQTT bridge: {capability}_{deviceShort}
        // Use first 8 chars of device ID (without dashes)
        // Example: ae4b77cb-... -> ae4b77cb -> camera.camera_preview_ae4b77cb
        const deviceShortId = this._sanitizeDeviceId(deviceId);

        return `  - type: vertical-stack
    title: ${JSON.stringify(deviceName)}
    cards:
      # Main device card with poster and controls
      - type: grid
        columns: 2
        square: false
        cards:
          # Poster thumbnail (left side)
          - type: picture-entity
            entity: camera.camera_preview_${deviceShortId}
            show_state: false
            show_name: false
            camera_view: live
            aspect_ratio: '2:3'
            tap_action:
              action: more-info
          
          # Device info and controls (right side)
          - type: vertical-stack
            cards:
              # Quick controls
              - type: horizontal-stack
                cards:
                  - type: button
                    entity: switch.power_toggle_${deviceShortId}
                    name: Power
                    icon: mdi:power
                    tap_action:
                      action: toggle
                    show_state: true
                  - type: button
                    entity: select.mode_select_${deviceShortId}
                    name: Mode
                    icon: mdi:monitor-dashboard
                    tap_action:
                      action: more-info
                    show_state: true
              
              # Device status
              - type: glance
                columns: 2
                entities:
                  - entity: sensor.device_status_${deviceShortId}
                    name: Status
                  - entity: sensor.device_wsstatus_${deviceShortId}
                    name: Screen
                show_name: true
                show_state: true
      
      # Playback controls
      - type: horizontal-stack
        cards:
          - type: button
            tap_action:
              action: call-service
              service: button.press
              target:
                entity_id: button.playback_previous_${deviceShortId}
            icon: mdi:skip-previous
            show_name: false
          - type: button
            tap_action:
              action: call-service
              service: button.press
              target:
                entity_id: button.playback_pause_${deviceShortId}
            icon: mdi:pause
            show_name: false
          - type: button
            tap_action:
              action: call-service
              service: button.press
              target:
                entity_id: button.playback_resume_${deviceShortId}
            icon: mdi:play
            show_name: false
          - type: button
            tap_action:
              action: call-service
              service: button.press
              target:
                entity_id: button.playback_next_${deviceShortId}
            icon: mdi:skip-next
            show_name: false
      
      # Now Playing - Compact info
      - type: entities
        title: Now Playing
        show_header_toggle: false
        entities:
          - entity: sensor.media_title_${deviceShortId}
            name: Title
            icon: mdi:movie-open
          - entity: sensor.media_year_${deviceShortId}
            name: Year
            icon: mdi:calendar
          - entity: sensor.media_rating_${deviceShortId}
            name: Rating
            icon: mdi:star
          - entity: sensor.media_contentrating_${deviceShortId}
            name: Content Rating
            icon: mdi:certificate
          - entity: sensor.media_genres_${deviceShortId}
            name: Genres
            icon: mdi:tag-multiple
          - entity: sensor.media_runtime_${deviceShortId}
            name: Runtime
            icon: mdi:clock-outline
      
      # Device info - Compact
      - type: entities
        title: Device Info
        show_header_toggle: false
        entities:
          - entity: sensor.device_id_${deviceShortId}
            name: Device ID
            icon: mdi:identifier
          - entity: sensor.device_location_${deviceShortId}
            name: Location
            icon: mdi:map-marker
          - entity: sensor.device_resolution_${deviceShortId}
            name: Resolution
            icon: mdi:monitor
          - entity: sensor.device_clienttype_${deviceShortId}
            name: Client Type
            icon: mdi:application`;
    }

    /**
     * Sanitize device ID for entity names
     * Takes first 8 chars of UUID and makes alphanumeric
     */
    _sanitizeDeviceId(id) {
        return id.substring(0, 8).replace(/-/g, '').toLowerCase();
    }

    /**
     * Get preview info for dashboard
     */
    getPreviewInfo(devices = []) {
        const entityCount = devices.length * 15; // Approximate entities per device

        return {
            version: this.version,
            deviceCount: devices.length,
            estimatedEntityCount: entityCount,
            devices: devices.map(d => ({
                id: d.id,
                name: d.name,
                status: d.status,
                mode: d.clientInfo?.mode,
            })),
        };
    }
}

module.exports = new HADashboardGenerator();
