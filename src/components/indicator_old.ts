import St from 'gi://St';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

enum VPN_STATE {
    DISCONNECTED = 0,
    CONNECTING = 1,
    CONNECTED = 2,
    ERROR = 3,
    WAITING_DAEMON = 4,
}

// If the daemon does not start within this time, switch to error state
const MAX_DAEMON_WAIT_TIME = 30; // seconds
const DAEMON_CHECK_INTERVAL = 2; // seconds

export class CatoVPNIndicator extends PanelMenu.Button {
    _state: VPN_STATE = VPN_STATE.DISCONNECTED;
    _statusCheckTimeout: number | null = null;
    _errorMessage: string = '';
    _aggressiveCheckCount: number = 0;

    _iconPath: string = '';

    // DAEMON SETTINGS
    _maxDaemonWaitTime: number = MAX_DAEMON_WAIT_TIME;
    _daemonWaitTimeout: number | null = null;
    _daemonWaitStartTime: number | null = null;

    // UI elements
    _icon: St.Icon | null = null;
    _statusLabel: PopupMenu.PopupMenuItem | null = null;
    _errorLabel: PopupMenu.PopupMenuItem | null = null;
    _connectItem: PopupMenu.PopupMenuItem | null = null;
    _disconnectItem: PopupMenu.PopupMenuItem | null = null;
    _refreshItem: PopupMenu.PopupMenuItem | null = null;

    _init() {
        super._init(0.0, _('Cato VPN Indicator'));

        // Set up custom icon path
        const fn = Gio.File.new_for_uri(import.meta.url);
        this._iconPath = fn?.get_parent()?.get_child('icons').get_path() ?? '';
        console.warn('Custom icon path', this._iconPath);

        // Create the icon
        this._icon = this._getStIcon('cato-vpn-disconnected-symbolic');
        this.add_child(this._icon);

        // Initialize state
        this._state = VPN_STATE.DISCONNECTED;
        this._statusCheckTimeout = null;
        this._daemonWaitTimeout = null;
        this._daemonWaitStartTime = null;
        this._maxDaemonWaitTime = MAX_DAEMON_WAIT_TIME;
        this._errorMessage = '';

        // Build menu
        this._buildMenu();

        // Update initial state
        this._checkStatus();

        // Start periodic status checking
        this._startStatusPolling();
    }

    _getStIcon(iconName: string): St.Icon {
        const iconFullPath = `${this._iconPath}/${iconName}.svg`;
        console.warn(`[Cato VPN] Loading icon: ${iconFullPath}`);
        try {
            const icon = Gio.icon_new_for_string(iconFullPath);
            console.warn(`[Cato VPN] Successfully loaded icon: ${iconName}`);
            return new St.Icon({
                // @ts-expect-error - Gio.Icon compatibility
                gicon: icon,
                icon_size: 16,
            });
        } catch (e) {
            console.warn(`[Cato VPN] Failed to load icon ${iconName}: ${e}`);
            if (e instanceof Error) {
                console.warn(`[Cato VPN] Exception: ${e.message}`);
                console.warn(`[Cato VPN] Stack: ${e.stack}`);
            }
            throw e;
        }
    }

    _buildMenu() {
        const menu = this.menu as PopupMenu.PopupMenu;
        // Status label
        this._statusLabel = new PopupMenu.PopupMenuItem(
            _('Status: Disconnected'),
            {
                reactive: false,
                can_focus: false,
            },
        );
        this._statusLabel.label.style_class = 'cato-vpn-status-label';
        (this.menu as PopupMenu.PopupMenu).addMenuItem(this._statusLabel);

        // Error message label (initially hidden)
        this._errorLabel = new PopupMenu.PopupMenuItem('', {
            reactive: false,
            can_focus: false,
        });
        this._errorLabel.label.style_class = 'cato-vpn-error-label';
        this._errorLabel.visible = false;
        menu.addMenuItem(this._errorLabel);

        // Separator
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        // Connect button
        this._connectItem = new PopupMenu.PopupMenuItem(_('Connect'));
        this._connectItem.connect('activate', () => {
            this._connect();
        });
        menu.addMenuItem(this._connectItem);

        // Disconnect button
        this._disconnectItem = new PopupMenu.PopupMenuItem(_('Disconnect'));
        this._disconnectItem.connect('activate', () => {
            this._disconnect();
        });
        menu.addMenuItem(this._disconnectItem);

        // Separator
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        // Refresh status button
        this._refreshItem = new PopupMenu.PopupMenuItem(_('Refresh Status'));
        this._refreshItem.connect('activate', () => {
            this._checkStatus();
        });
        menu.addMenuItem(this._refreshItem);
    }

    _updateUI() {
        console.warn(
            `[Cato VPN] _updateUI called with state: ${VPN_STATE[this._state]}`,
        );

        // Safety check: ensure all UI elements are initialized
        if (!this._statusLabel) {
            console.warn(
                '[Cato VPN] ERROR: this._statusLabel is null in _updateUI!',
            );
            return;
        }
        if (!this._connectItem) {
            console.warn(
                '[Cato VPN] ERROR: this._connectItem is null in _updateUI!',
            );
            return;
        }
        if (!this._disconnectItem) {
            console.warn(
                '[Cato VPN] ERROR: this._disconnectItem is null in _updateUI!',
            );
            return;
        }
        if (!this._errorLabel) {
            console.warn(
                '[Cato VPN] ERROR: this._errorLabel is null in _updateUI!',
            );
            return;
        }

        switch (this._state) {
            case VPN_STATE.DISCONNECTED:
                console.warn(
                    `[Cato VPN] Setting DISCONNECTED state - Connect visible: true, Disconnect visible: false`,
                );
                this._icon = this._getStIcon('cato-vpn-disconnected-symbolic');
                this._statusLabel.label.text = _('Status: Disconnected');
                this._connectItem.visible = true;
                this._disconnectItem.visible = false;
                this._connectItem.setSensitive(true);
                this._errorLabel.visible = false;
                console.warn(
                    `[Cato VPN] After setting: Connect visible = ${this._connectItem.visible}, Disconnect visible = ${this._disconnectItem.visible}`,
                );
                break;

            case VPN_STATE.CONNECTING:
                this._icon = this._getStIcon('cato-vpn-connecting-symbolic');
                this._statusLabel.label.text = _('Status: Connecting...');
                this._connectItem.visible = true;
                this._disconnectItem.visible = false;
                this._connectItem.setSensitive(false);
                this._errorLabel.visible = false;
                break;

            case VPN_STATE.CONNECTED:
                this._icon = this._getStIcon('cato-vpn-connected-symbolic');
                this._statusLabel.label.text = _('Status: Connected');
                this._connectItem.visible = false;
                this._disconnectItem.visible = true;
                this._errorLabel.visible = false;
                break;

            case VPN_STATE.ERROR:
                this._icon = this._getStIcon('dialog-error-symbolic');
                this._statusLabel.label.text = _('Status: Error');
                this._connectItem.visible = true;
                this._disconnectItem.visible = false;
                this._connectItem.setSensitive(true);
                this._errorLabel.label.text = this._errorMessage;
                this._errorLabel.visible = true;
                break;

            case VPN_STATE.WAITING_DAEMON:
                this._icon = this._getStIcon('content-loading-symbolic');
                this._statusLabel.label.text = _(
                    'Status: Waiting for daemon...',
                );
                this._connectItem.visible = false;
                this._disconnectItem.visible = false;
                this._errorLabel.visible = false;
                break;
        }
    }

    _connect() {
        console.warn('[Cato VPN] _connect() called');
        this._state = VPN_STATE.CONNECTING;
        this._updateUI();

        try {
            console.warn('[Cato VPN] Starting cato-sdp process');
            const proc = Gio.Subprocess.new(
                ['cato-sdp', 'start'],
                Gio.SubprocessFlags.STDOUT_PIPE |
                    Gio.SubprocessFlags.STDERR_PIPE,
            );

            proc.communicate_utf8_async(null, null, (proc, res) => {
                try {
                    if (!proc) {
                        throw new Error('Failed to start cato-sdp process');
                    }
                    const [, stdout, stderr] =
                        proc.communicate_utf8_finish(res);
                    const exitStatus = proc.get_exit_status();

                    console.warn(
                        `[Cato VPN] cato-sdp process finished with exit code: ${exitStatus}`,
                    );
                    console.warn(`[Cato VPN] cato-sdp stdout: ${stdout}`);
                    console.warn(`[Cato VPN] cato-sdp stderr: ${stderr}`);

                    if (exitStatus !== 0 && stderr) {
                        // Connection failed
                        this._state = VPN_STATE.ERROR;
                        this._errorMessage =
                            stderr.trim() || _('Failed to start connection');
                        this._updateUI();
                        Main.notify(
                            _('Cato VPN'),
                            _('Failed to connect: ') + this._errorMessage,
                        );
                        return;
                    }

                    // Check if output indicates connection started
                    if (stdout) {
                        const output = stdout.toLowerCase();
                        if (
                            output.includes('connecting') ||
                            output.includes('established')
                        ) {
                            // Connection initiated, keep checking status
                            this._state = VPN_STATE.CONNECTING;
                            this._updateUI();
                        }
                    }

                    // Start aggressive polling during connection attempt
                    this._startAggressivePolling();
                } catch (e) {
                    if (e instanceof Error) {
                        console.warn(
                            `[Cato VPN] Exception in communicate_utf8_async: ${e.message}`,
                        );
                        logError(e, 'Failed to connect to Cato VPN');
                        Main.notify(
                            _('Cato VPN'),
                            _('Failed to connect: ') + e.message,
                        );
                        this._errorMessage = e.message;
                    }
                    this._state = VPN_STATE.ERROR;
                    this._updateUI();
                }
            });
        } catch (e) {
            if (e instanceof Error) {
                console.warn(
                    `[Cato VPN] Exception starting cato-sdp: ${e.message}`,
                );
                logError(e, 'Failed to start Cato VPN');
                Main.notify(_('Cato VPN'), _('Failed to start: ') + e.message);
                this._errorMessage = e.message;
            }
            this._state = VPN_STATE.ERROR;
            this._updateUI();
        }
    }

    _disconnect() {
        try {
            const proc = Gio.Subprocess.new(
                ['cato-sdp', 'stop'],
                Gio.SubprocessFlags.STDOUT_PIPE |
                    Gio.SubprocessFlags.STDERR_PIPE,
            );

            proc.communicate_utf8_async(null, null, (proc, res) => {
                try {
                    if (!proc) {
                        logError(
                            new Error('Failed to start cato-sdp process'),
                            'Disconnect failed',
                        );
                        Main.notify(
                            _('Cato VPN'),
                            _('Failed to disconnect: Unknown error'),
                        );
                        return;
                    }
                    proc.communicate_utf8_finish(res);

                    // Start aggressive polling during disconnection
                    this._startAggressivePolling();
                } catch (e) {
                    if (e instanceof Error) {
                        logError(e, 'Failed to disconnect from Cato VPN');
                        Main.notify(
                            _('Cato VPN'),
                            _('Failed to disconnect: ') + e.message,
                        );
                    }
                }
            });
        } catch (e) {
            if (e instanceof Error) {
                logError(e, 'Failed to stop Cato VPN');
                Main.notify(_('Cato VPN'), _('Failed to stop: ') + e.message);
            }
        }
    }

    _checkDaemonStatus(callback: (isActive: string | boolean) => void) {
        try {
            const proc = Gio.Subprocess.new(
                ['systemctl', 'status', 'cato-client'],
                Gio.SubprocessFlags.STDOUT_PIPE |
                    Gio.SubprocessFlags.STDERR_PIPE,
            );

            proc.communicate_utf8_async(null, null, (proc, res) => {
                if (!proc) {
                    logError(
                        new Error('Failed to start systemctl process'),
                        'Daemon status check failed',
                    );
                    callback(false);
                    return;
                }
                try {
                    const [, stdout] = proc.communicate_utf8_finish(res);
                    const exitStatus = proc.get_exit_status();

                    // systemctl returns 0 if service is active, 3 if inactive, 4 if not found
                    const isActive =
                        exitStatus === 0 &&
                        stdout &&
                        stdout.toLowerCase().includes('active');
                    callback(isActive);
                } catch (e) {
                    if (e instanceof Error) {
                        logError(e, 'Failed to check daemon status');
                    }
                    callback(false);
                }
            });
        } catch (e) {
            if (e instanceof Error) {
                logError(e, 'Failed to execute systemctl');
            }
            callback(false);
        }
    }

    _waitForDaemon(onSuccess: () => void, onTimeout: () => void) {
        this._daemonWaitStartTime = GLib.get_monotonic_time();

        this._daemonWaitTimeout = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            DAEMON_CHECK_INTERVAL * 1000,
            () => {
                const elapsedSeconds =
                    (GLib.get_monotonic_time() -
                        (this._daemonWaitStartTime ?? 0)) /
                    1000000;

                if (elapsedSeconds >= this._maxDaemonWaitTime) {
                    this._daemonWaitTimeout = null;
                    onTimeout();
                    return GLib.SOURCE_REMOVE;
                }

                this._checkDaemonStatus((isActive) => {
                    if (isActive) {
                        if (this._daemonWaitTimeout) {
                            GLib.Source.remove(this._daemonWaitTimeout);
                            this._daemonWaitTimeout = null;
                        }
                        onSuccess();
                    }
                });

                return GLib.SOURCE_CONTINUE;
            },
        );
    }

    _checkStatus() {
        try {
            const proc = Gio.Subprocess.new(
                ['cato-sdp', 'status'],
                Gio.SubprocessFlags.STDOUT_PIPE |
                    Gio.SubprocessFlags.STDERR_PIPE,
            );

            proc.communicate_utf8_async(null, null, (proc, res) => {
                try {
                    if (!proc) {
                        throw new Error('Failed to start cato-sdp process');
                    }
                    const [, stdout, stderr] =
                        proc.communicate_utf8_finish(res);
                    const exitStatus = proc.get_exit_status();

                    // Check if command failed (command not found or other error)
                    if (exitStatus !== 0 && stderr) {
                        const errorMsg = stderr.toLowerCase();

                        if (
                            errorMsg.includes('command not found') ||
                            errorMsg.includes('no such file')
                        ) {
                            this._state = VPN_STATE.ERROR;
                            this._errorMessage = _(
                                'cato-sdp command not found',
                            );
                            this._updateUI();
                            return;
                        } else if (
                            errorMsg.includes('daemon') ||
                            errorMsg.includes('failed to initialize')
                        ) {
                            // Daemon not ready, start waiting
                            this._state = VPN_STATE.WAITING_DAEMON;
                            this._updateUI();

                            this._waitForDaemon(
                                () => {
                                    // Daemon is ready, check status again
                                    this._checkStatus();
                                },
                                () => {
                                    // Timeout waiting for daemon
                                    this._state = VPN_STATE.ERROR;
                                    this._errorMessage =
                                        _('Daemon failed to start within ') +
                                        this._maxDaemonWaitTime +
                                        _(' seconds');
                                    this._updateUI();
                                },
                            );
                            return;
                        }
                    }

                    if (stdout) {
                        const status = stdout.toLowerCase();

                        // Parse status output to determine state
                        // Check for authenticated state (fully connected)
                        if (
                            status.includes('state_authenticated') ||
                            status.includes('state = state_authenticated')
                        ) {
                            this._state = VPN_STATE.CONNECTED;
                        }
                        // Check for connecting/unauth states
                        else if (
                            status.includes('state_connected_unauth') ||
                            status.includes('state = state_connected_unauth') ||
                            status.includes('connecting...') ||
                            status.includes('please wait')
                        ) {
                            this._state = VPN_STATE.CONNECTING;
                        }
                        // Check for disconnected state
                        else if (
                            status.includes('disconnected') ||
                            status.includes('is disconnected')
                        ) {
                            this._state = VPN_STATE.DISCONNECTED;
                        }
                        // Default to disconnected if we can't determine
                        else {
                            this._state = VPN_STATE.DISCONNECTED;
                        }
                    } else {
                        this._state = VPN_STATE.DISCONNECTED;
                    }

                    this._updateUI();
                } catch (e) {
                    if (e instanceof Error) {
                        console.warn(
                            `[Cato VPN] Exception in status parsing: ${e.message}`,
                        );
                        console.warn(`[Cato VPN] Exception stack: ${e.stack}`);
                        logError(e, 'Failed to parse Cato VPN status');
                        this._errorMessage = e.message;
                    } else {
                        console.warn(
                            `[Cato VPN] Non-Error exception caught: ${e}`,
                        );
                    }
                    // Check if it's a daemon issue
                    this._checkDaemonStatus((isActive) => {
                        if (!isActive) {
                            this._state = VPN_STATE.WAITING_DAEMON;
                            this._updateUI();

                            this._waitForDaemon(
                                () => this._checkStatus(),
                                () => {
                                    this._state = VPN_STATE.ERROR;
                                    this._errorMessage = _(
                                        'Daemon not available',
                                    );
                                    this._updateUI();
                                },
                            );
                        } else {
                            this._state = VPN_STATE.ERROR;
                            this._updateUI();
                        }
                    });
                }
            });
        } catch (e) {
            if (e instanceof Error) {
                logError(e, 'Failed to start Cato VPN status check');
                this._errorMessage =
                    _('Failed to execute cato-sdp: ') + e.message;
            }
            this._state = VPN_STATE.ERROR;
            this._updateUI();
        }
    }

    _startStatusPolling() {
        // Check status every 5 seconds
        this._statusCheckTimeout = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT,
            5,
            () => {
                this._checkStatus();
                return GLib.SOURCE_CONTINUE;
            },
        );
    }

    _startAggressivePolling() {
        // Stop the regular polling first
        this._stopStatusPolling();

        // Poll every 500ms for faster feedback during state transitions
        this._aggressiveCheckCount = 0;
        this._statusCheckTimeout = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            500,
            () => {
                this._checkStatus();
                this._aggressiveCheckCount++;

                // Stop aggressive polling after checking for 20 seconds (40 checks)
                // or if we reach a stable state (connected or disconnected)
                if (
                    this._aggressiveCheckCount >= 40 ||
                    this._state === VPN_STATE.CONNECTED ||
                    this._state === VPN_STATE.DISCONNECTED
                ) {
                    this._startStatusPolling();
                    return GLib.SOURCE_REMOVE;
                }

                return GLib.SOURCE_CONTINUE;
            },
        );
    }

    _stopStatusPolling() {
        if (this._statusCheckTimeout) {
            GLib.Source.remove(this._statusCheckTimeout);
            this._statusCheckTimeout = null;
        }
    }

    _stopDaemonWait() {
        if (this._daemonWaitTimeout) {
            GLib.Source.remove(this._daemonWaitTimeout);
            this._daemonWaitTimeout = null;
        }
    }

    destroy() {
        this._stopStatusPolling();
        this._stopDaemonWait();
        super.destroy();
    }
}
