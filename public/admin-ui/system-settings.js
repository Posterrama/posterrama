// Every setting on the System page, once: the page, search and the tests use this list.
import { timesInput, timesInWords } from './times.js';
import { togetherInput, TOGETHER } from './together.js';

const on = key => v => !!v(key);

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}(\/([12]?\d|3[0-2]))?$/;
const isIPv6 = text => {
    const [, address, range] = /^([\da-f:.]+)(?:\/(\d{1,3}))?$/i.exec(text) || [];
    if (!address?.includes(':') || Number(range) > 128) return false;
    try {
        return !!new URL(`http://[${address}]/`);
    } catch (_) {
        return false;
    }
};
export const isAddress = text => (IPV4.test(text) && !/(^|\.)0\d/.test(text)) || isIPv6(text);

/** Topics without fields draw themselves in system.js */
export const TOPICS = [
    {
        id: 'overview',
        title: 'Overview',
        help: 'How Posterrama is doing',
        also: 'health memory processor cpu disk uptime running status performance',
        glyph: 'gauge',
    },
    {
        id: 'updates',
        title: 'Updates',
        help: 'New versions of Posterrama',
        also: 'version upgrade release rollback install',
        glyph: 'download',
    },
    {
        id: 'behaviour',
        title: 'Behaviour of screens',
        help: 'On and off times, the same or different posters, and protection against burn-in',
        also: 'oled sync synchronous change unique double pause schedule night sleep dark clock weekend',
        glyph: 'screens',
        fields: [
            {
                key: 'displaySchedule',
                label: 'On and off times',
                help: 'A screen that is off is black and loads nothing. It goes by its own clock, or by the time zone chosen for the clock under Look. Profiles and screens can have other times: choose them under Screens.',
                type: 'custom',
                draw: timesInput,
                words: timesInWords,
                def: { enabled: false, on: '08:00', off: '23:00', days: {} },
            },
            {
                key: 'syncEnabled',
                label: 'Posters on several screens',
                type: 'custom',
                draw: (value, change) => togetherInput(value, change),
                options: TOGETHER,
                def: true,
            },
            {
                key: 'pauseIndicator.enabled',
                label: 'Show that a screen is paused',
                help: 'A sign in the middle of the screen',
                type: 'switch',
                def: true,
            },
            {
                key: 'screenMenu.enabled',
                label: 'Choose the look on the screen itself',
                help: 'With the remote control of a TV, or the M key. It holds for that screen only. Turn it off for a screen in public.',
                type: 'switch',
                def: true,
            },
            {
                key: 'burnInPrevention.enabled',
                label: 'Protect against burn-in',
                help: 'For OLED and plasma screens that are on all day',
                type: 'switch',
                def: false,
            },
            {
                key: 'burnInPrevention.level',
                label: 'How strong',
                type: 'choice',
                options: [
                    ['subtle', 'Hardly visible'],
                    ['moderate', 'Normal'],
                    ['aggressive', 'Strong'],
                ],
                def: 'subtle',
                when: on('burnInPrevention.enabled'),
            },
            {
                key: 'burnInPrevention.pixelShift.enabled',
                label: 'Move the picture a few pixels',
                type: 'switch',
                def: true,
                when: on('burnInPrevention.enabled'),
            },
            {
                key: 'burnInPrevention.elementCycling.enabled',
                label: 'Move clock, logo and texts now and then',
                type: 'switch',
                def: true,
                when: on('burnInPrevention.enabled'),
            },
            {
                key: 'burnInPrevention.screenRefresh.enabled',
                label: 'Refresh the whole screen now and then',
                help: 'A black flash of a moment',
                type: 'switch',
                def: false,
                when: on('burnInPrevention.enabled'),
            },
            {
                key: 'clientDebugViewer.enabled',
                label: 'Technical information on the screens',
                help: 'For finding a problem. Leave it off otherwise.',
                type: 'switch',
                def: false,
            },
        ],
    },
    {
        id: 'address',
        title: 'Address and network',
        help: 'What visitors see at the address of Posterrama, and on which port',
        also: 'url landing redirect port host website public site whitelist allow ip',
        glyph: 'link',
        fields: [
            {
                key: 'rootRoute.behavior',
                label: 'At the address of Posterrama',
                type: 'choice',
                options: [
                    ['landing', 'Welcome page'],
                    ['redirect', 'Posters at once'],
                ],
                def: 'landing',
                help: 'With “Posters at once” a TV only needs the address, without anything behind it.',
            },
            {
                key: 'rootRoute.statusCode',
                label: 'Kind of redirect',
                help: '302 is right for nearly everyone',
                type: 'select',
                options: [
                    [302, '302 Found'],
                    [307, '307 Temporary redirect'],
                ],
                def: 302,
                when: v => v('rootRoute.behavior') === 'redirect',
            },
            {
                key: 'rootRoute.bypassParam',
                label: 'Word that still opens the welcome page',
                help: 'Put it behind the address, for example ?landing=1',
                type: 'text',
                maxlength: 32,
                def: 'landing',
                check: text =>
                    /^[A-Za-z][\w-]{0,31}$/.test(text)
                        ? ''
                        : 'Start with a letter; then letters, digits, _ or -, at most 32 in total',
                when: v => v('rootRoute.behavior') === 'redirect',
            },
            {
                key: 'baseUrl',
                label: 'Address from outside',
                help: 'Only when Posterrama is behind a proxy. Home Assistant gets the posters from there',
                type: 'text',
                placeholder: 'https://posters.example.com',
                def: '',
                trim: true,
                check: text =>
                    !text.trim() || /^https?:\/\/[^\s/]+\S*$/i.test(text.trim())
                        ? ''
                        : 'Start with http:// or https://',
            },
            {
                key: 'serverPort',
                label: 'Port of Posterrama',
                help: 'Restarts after a change; screens then need the new address',
                type: 'number',
                min: 1,
                max: 65535,
                def: 4000,
                restart: true,
            },
            {
                key: 'announce.enabled',
                label: 'Let TVs find Posterrama',
                help: 'The app for TVs then finds this address by itself. Only on your own network',
                type: 'switch',
                def: true,
            },
            {
                key: 'siteServer.enabled',
                label: 'Public page on another port',
                help: 'A presentation page without access to the settings',
                type: 'switch',
                def: false,
                restart: true,
            },
            {
                key: 'siteServer.port',
                label: 'Port of the public page',
                type: 'number',
                min: 1024,
                max: 65535,
                def: 4001,
                restart: true,
                when: on('siteServer.enabled'),
            },
            {
                key: 'deviceMgmt.bypass.ipAllowList',
                label: 'Screens that need no registration',
                help: 'Addresses in your network that show posters without being in your list of screens, unless you connect one with a code. One address, or a range such as 192.168.1.0/24.',
                type: 'addresses',
                validate: text =>
                    isAddress(text)
                        ? ''
                        : 'Type an address such as 192.168.1.25, 192.168.0.0/16 or fe80::1',
                def: [],
            },
        ],
    },
    {
        id: 'home',
        title: 'Home Assistant',
        help: 'Operate your screens from your smart home, over MQTT',
        also: 'mqtt broker mosquitto smart home automation dashboard discovery',
        glyph: 'remote',
        fields: [
            {
                key: 'mqtt.enabled',
                label: 'Connect to Home Assistant',
                help: 'Needs an MQTT broker, such as the Mosquitto add-on',
                type: 'switch',
                def: false,
            },
            {
                key: 'mqtt.broker.host',
                label: 'Address of the broker',
                type: 'text',
                placeholder: '192.168.1.10',
                def: '',
                trim: true,
                when: on('mqtt.enabled'),
            },
            {
                key: 'mqtt.broker.port',
                label: 'Port',
                type: 'number',
                min: 1,
                max: 65535,
                def: 1883,
                when: on('mqtt.enabled'),
            },
            {
                key: 'mqtt.broker.username',
                label: 'Username',
                type: 'text',
                placeholder: 'Empty if there is none',
                def: '',
                trim: true,
                when: on('mqtt.enabled'),
            },
            {
                key: 'mqtt.broker.password',
                label: 'Password',
                type: 'secret',
                when: on('mqtt.enabled'),
            },
            {
                key: 'mqtt.discovery.enabled',
                label: 'Screens appear by themselves',
                help: 'Home Assistant finds them without further settings',
                type: 'switch',
                def: true,
                when: on('mqtt.enabled'),
            },
        ],
    },
    {
        id: 'storage',
        title: 'Refresh and storage',
        help: 'How often the library is read, and room for copies of posters',
        also: 'cache disk clean clear images memory refresh playlist',
        glyph: 'library',
        fields: [
            {
                key: 'backgroundRefreshMinutes',
                label: 'Look for new titles every',
                type: 'select',
                options: [
                    [0, 'Only when I ask'],
                    [15, '15 minutes'],
                    [30, '30 minutes'],
                    [60, 'Hour'],
                    [120, '2 hours'],
                    [360, '6 hours'],
                    [720, '12 hours'],
                    [1440, 'Day'],
                ],
                other: v => `${v} minutes`,
                def: 60,
            },
            {
                key: 'cache.maxSizeGB',
                label: 'Room for copies of posters',
                help: 'Copies make screens faster. The oldest go first.',
                type: 'number',
                unit: 'GB',
                min: 0.5,
                max: 100000,
                step: 0.5,
                def: 2,
            },
        ],
    },
    {
        id: 'backups',
        title: 'Backups',
        help: 'Copies of your settings, screens and profiles',
        also: 'restore save schedule automatic copy settings',
        glyph: 'copy',
        fields: [
            {
                key: 'backups.enabled',
                label: 'Make a backup every day',
                type: 'switch',
                def: true,
            },
            {
                key: 'backups.time',
                label: 'At',
                type: 'text',
                input: 'time',
                def: '03:30',
                when: on('backups.enabled'),
            },
            {
                key: 'backups.retention',
                label: 'Keep the last',
                unit: 'backups',
                type: 'number',
                min: 1,
                max: 60,
                def: 5,
            },
            {
                key: 'backups.retentionDays',
                label: 'And remove what is older than',
                help: '0 keeps them however old they are',
                unit: 'days',
                type: 'number',
                min: 0,
                max: 365,
                def: 0,
            },
        ],
    },
    // >>> Front Row: the online demo leaves this out, see scripts/build-demo.js
    {
        id: 'front-row',
        title: 'Front Row',
        help: 'Extras for your own cinema',
        also: 'licence license key buy bought order paid extras cinema opening countdown lights',
        glyph: 'seat',
        only: 'frontRow',
        fields: [],
    },
    // <<< Front Row
    {
        id: 'access',
        title: 'Your account',
        help: 'Password, two-step login and a key for other programs',
        also: 'password login two factor 2fa photo avatar api key token security account',
        glyph: 'lock',
    },
    {
        id: 'logs',
        title: 'Log',
        help: 'What Posterrama did, and what went wrong',
        also: 'logs errors warnings debug level export download problem',
        glyph: 'list',
        wide: true,
        fields: [],
    },
    {
        id: 'performance',
        title: 'Performance',
        help: 'How fast it answers, and how busy this computer is',
        also: 'speed cpu memory requests latency endpoints chart slow',
        glyph: 'gauge',
        wide: true,
        fields: [],
    },
    {
        id: 'help',
        title: 'Help',
        help: 'Look something up, report a problem or restart',
        also: 'log performance github report bug documentation api restart logout support',
        glyph: 'help',
    },
];

/** The topics that this Posterrama has. `only` names something in the answer with the settings. */
export const topicsOf = settings => TOPICS.filter(({ only }) => !only || settings?.[only]);

export const allSystemFields = () =>
    TOPICS.flatMap(topic => (topic.fields || []).map(field => ({ topic, field })));
