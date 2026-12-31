/**
 * Tests for realtime-server module
 * Issue #83: Extract WebSocket Server Setup
 */

const { initializeWebSocketServer, initializeSSEServer } = require('../../lib/realtime-server');

describe('realtime-server', () => {
    describe('initializeWebSocketServer', () => {
        let mockHttpServer, mockWsHub, mockDeviceStore, mockLogger;

        beforeEach(() => {
            mockHttpServer = {};
            mockWsHub = {
                init: jest.fn(),
            };
            mockDeviceStore = {
                verifyDevice: jest.fn(),
            };
            mockLogger = {
                info: jest.fn(),
                warn: jest.fn(),
                error: jest.fn(),
                debug: jest.fn(),
            };
        });

        it('should initialize WebSocket hub with correct options', () => {
            initializeWebSocketServer({
                httpServer: mockHttpServer,
                wsHub: mockWsHub,
                deviceStore: mockDeviceStore,
                logger: mockLogger,
            });

            expect(mockWsHub.init).toHaveBeenCalledWith(mockHttpServer, {
                path: '/ws/devices',
                verifyDevice: mockDeviceStore.verifyDevice,
            });
            expect(mockLogger.info).toHaveBeenCalledWith(
                'WebSocket server initialized on /ws/devices'
            );
        });

        it('should handle initialization errors gracefully', () => {
            const error = new Error('WebSocket init failed');
            mockWsHub.init.mockImplementation(() => {
                throw error;
            });

            initializeWebSocketServer({
                httpServer: mockHttpServer,
                wsHub: mockWsHub,
                deviceStore: mockDeviceStore,
                logger: mockLogger,
            });

            expect(mockLogger.warn).toHaveBeenCalledWith(
                '[WS] WebSocket initialization failed:',
                error.message
            );
        });
    });

    describe('events for the open admin pages', () => {
        afterEach(() => {
            delete global.adminSseClients;
            delete global.__adminSSEBroadcast;
        });

        it('reach every page, also when one of them is gone', () => {
            initializeSSEServer();
            const page = { write: jest.fn() };
            const gone = {
                write: jest.fn(() => {
                    throw new Error('closed');
                }),
            };
            global.adminSseClients = new Set([gone, page]);
            expect(global.__adminSSEBroadcast('device-ws', { id: 'a' })).toBe(true);
            expect(page.write).toHaveBeenCalledWith('event: device-ws\ndata: {"id":"a"}\n\n');
        });

        it('that cannot be sent do no harm', () => {
            initializeSSEServer();
            expect(global.__adminSSEBroadcast('nobody listens')).toBe(true);
            const circle = {};
            circle.self = circle;
            expect(global.__adminSSEBroadcast('x', circle)).toBe(false);
        });
    });
});
