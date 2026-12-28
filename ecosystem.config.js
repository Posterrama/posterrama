/**
 * PM2 Configuration for posterrama.app
 * This file defines how the application should be run and managed by PM2.
 */
const pkg = require('./package.json');
const fs = require('fs');
const path = require('path');
const { heapMb, restartMb } = require('./config/memory-limits').memoryLimits();

// Load environment variables from .env file
function loadEnvFile() {
    const envPath = path.join(__dirname, '.env');
    const envVars = {};

    if (fs.existsSync(envPath)) {
        const envContent = fs.readFileSync(envPath, 'utf8');
        try {
            // The server reads .env with the same parser, so quotes and comments mean the same
            return require('dotenv').parse(envContent);
        } catch (_) {
            // Dependencies are not installed yet: read the simple cases below
        }
        const lines = envContent.split('\n');

        for (const line of lines) {
            const trimmedLine = line.trim();
            if (trimmedLine && !trimmedLine.startsWith('#') && trimmedLine.includes('=')) {
                const [key, ...valueParts] = trimmedLine.split('=');
                let value = valueParts.join('=');

                // Remove quotes if present
                if (
                    (value.startsWith('"') && value.endsWith('"')) ||
                    (value.startsWith("'") && value.endsWith("'"))
                ) {
                    value = value.slice(1, -1);
                }

                envVars[key.trim()] = value;
            }
        }
    }

    return envVars;
}

module.exports = {
    apps: [
        {
            name: 'posterrama',
            // Not "npm start": PM2 would then watch the memory of npm instead of the server.
            // An older installation keeps starting npm until PM2 forgets it (pm2 delete), and npm
            // still needs this argument. The server ignores it.
            script: 'server.js',
            args: 'start',
            cwd: __dirname,
            version: pkg.version,
            watch: false, // Disabled auto-restart to prevent conflicts during config saves
            ignore_watch: ['node_modules', 'public', 'README.md', 'sessions', '.env', 'logs'],
            env: {
                // Default to production if not set in .env
                NODE_ENV: 'production',
                APP_VERSION: pkg.version,
                NODE_OPTIONS: `--max-old-space-size=${heapMb}`,
                ...loadEnvFile(), // Load .env (overrides defaults including NODE_ENV)
            },
            // Force environment update on restart
            restart_delay: 1000,
            max_memory_restart: `${restartMb}M`,
            kill_timeout: 7000, // Time to finish requests and save data (server.js needs up to 5s)
        },
    ],
};
