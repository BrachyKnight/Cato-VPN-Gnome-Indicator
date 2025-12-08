import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {type ExtensionIcon, type VPNState, VPN_STATE} from '../shared/types.js';

// GLOBAL SETTINGS //
const DEFAULT_VPN_STATE: VPNState = VPN_STATE.WAITING_DAEMON;
const STATUS_CHECK_INTERVAL = 2; // seconds
// If the daemon does not start within this time, switch to error state
const MAX_DAEMON_WAIT_TIME = 30; // seconds

export class CatoVPNIndicator extends PanelMenu.Button {
    _state: VPNState = DEFAULT_VPN_STATE;
    _statusCheckTimeout: number | null = null;
    _errorMessage: string = '';
    _aggressiveCheckCount: number = 0;

    _iconPath: string = '';

    // id of the scheduled timeout source for the run-to-completion poller
    _timeoutId: number | null = null;
    // when true, automatic polling is suspended until the manual action completes
    _manualIntervention: boolean = false;
    // internal flag: whether the run-to-completion poll loop is active
    _statusPollRunning: boolean = false;

    // DAEMON SETTINGS
    _isDaemonRunning: boolean = false;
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

    constructor(alignment?: St.Side, name?: string) {
        super(alignment ?? 0.0, name ?? _('Cato VPN Indicator'));
        // Set up custom icon path
        const fn = Gio.File.new_for_uri(import.meta.url);
        this._iconPath =
            fn?.get_parent()?.get_parent()?.get_child('icons').get_path() ?? '';

        // Create the icon
        this._icon = new St.Icon({
            gicon: this._getIcon('cato-vpn-disconnected-symbolic'),
            icon_size: 16,
        });
        this.add_child(this._icon);

        // Build menu
        this._buildMenu();

        // start the run-to-completion polling loop
        this._startStatusPolling();
    }

    _getIcon(iconName: ExtensionIcon): Gio.Icon {
        const iconFullPath = `${this._iconPath}/${iconName}.svg`;
        console.warn(`[Cato VPN] Loading icon: ${iconFullPath}`);
        try {
            const icon = Gio.icon_new_for_string(iconFullPath);
            console.warn(`[Cato VPN] Successfully loaded icon: ${iconName}`);

            return icon;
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
    }

    _updateUI() {
        switch (this._state) {
            case VPN_STATE.DISCONNECTED:
                this._icon?.set_gicon(
                    this._getIcon('cato-vpn-disconnected-symbolic'),
                );
                this._statusLabel?.label.set_text(_('Status: Disconnected'));
                break;
            case VPN_STATE.CONNECTING:
                this._icon?.set_gicon(
                    this._getIcon('cato-vpn-connecting-symbolic'),
                );
                this._statusLabel?.label.set_text(_('Status: Connecting'));
                break;

            case VPN_STATE.CONNECTED:
                this._icon?.set_gicon(
                    this._getIcon('cato-vpn-connected-symbolic'),
                );
                this._statusLabel?.label.set_text(_('Status: Connected'));
                break;

            case VPN_STATE.ERROR:
                this._icon?.set_gicon(this._getIcon('cato-vpn-error-symbolic'));
                this._statusLabel?.label.set_text(_('Status: Error'));
                break;

            case VPN_STATE.WAITING_DAEMON:
                this._icon?.set_gicon(
                    this._getIcon('cato-vpn-waiting-symbolic'),
                );
                this._statusLabel?.label.set_text(
                    _('Status: Waiting for daemon'),
                );
                break;
        }
    }

    _connect() {
        this._manualIntervention = true;
        console.warn('[Cato VPN] _connect() called');
        this._state = VPN_STATE.CONNECTING;
        this._updateUI();
        // Use Gio.Subprocess to start cato-sdp asynchronously and keep polling suspended
        this._stopStatusPolling();
        try {
            console.warn('[Cato VPN] Starting cato-sdp process');

            const proc = Gio.Subprocess.new(
                ['cato-sdp', 'start'],
                Gio.SubprocessFlags.STDOUT_PIPE |
                    Gio.SubprocessFlags.STDERR_PIPE,
            );

            proc.communicate_utf8_async(null, null, (proc, res) => {
                try {
                    if (!proc)
                        throw new Error('Failed to start cato-sdp process');
                    const [, stdout, stderr] =
                        proc.communicate_utf8_finish(res);
                    const exitStatus = proc.get_exit_status();

                    console.warn(
                        `[Cato VPN] cato-sdp start exit: ${exitStatus}`,
                    );
                    console.warn(`[Cato VPN] stdout: ${stdout}`);
                    console.warn(`[Cato VPN] stderr: ${stderr}`);

                    if (exitStatus !== 0) {
                        this._state = VPN_STATE.ERROR;
                        this._errorMessage =
                            (stderr || '').toString() ||
                            _('Failed to start connection');
                        Main.notify(
                            _('Cato VPN'),
                            _('Failed to connect: ') + this._errorMessage,
                        );
                    } else {
                        // best-effort: trigger a status check to detect connected state
                        this._state = VPN_STATE.CONNECTING;
                    }
                } catch (e) {
                    if (e instanceof Error) {
                        console.warn(
                            `[Cato VPN] Exception starting cato-sdp async: ${e.message}`,
                        );
                        logError(e, 'Failed to start Cato VPN');
                        Main.notify(
                            _('Cato VPN'),
                            _('Failed to start: ') + e.message,
                        );
                        this._errorMessage = e.message;
                        this._state = VPN_STATE.ERROR;
                    }
                } finally {
                    this._manualIntervention = false;
                    // resume polling (run-to-completion will skip if manualIntervention got set again)
                    this._startStatusPolling();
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
            this._manualIntervention = false;
            this._updateUI();
            this._startStatusPolling();
        }
    }

    _disconnect() {
        this._manualIntervention = true;
        this._stopStatusPolling();
        try {
            const proc = Gio.Subprocess.new(
                ['cato-sdp', 'stop'],
                Gio.SubprocessFlags.STDOUT_PIPE |
                    Gio.SubprocessFlags.STDERR_PIPE,
            );

            proc.communicate_utf8_async(null, null, (proc, res) => {
                try {
                    if (!proc)
                        throw new Error('Failed to start cato-sdp process');
                    const [, stdout, stderr] =
                        proc.communicate_utf8_finish(res);
                    const exitStatus = proc.get_exit_status();

                    console.warn(
                        `[Cato VPN] cato-sdp stop exit: ${exitStatus}`,
                    );
                    console.warn(`[Cato VPN] stdout: ${stdout}`);
                    console.warn(`[Cato VPN] stderr: ${stderr}`);

                    if (exitStatus !== 0) {
                        this._state = VPN_STATE.ERROR;
                        this._errorMessage =
                            (stderr || '').toString() ||
                            _('Failed to stop connection');
                        Main.notify(
                            _('Cato VPN'),
                            _('Failed to disconnect: ') + this._errorMessage,
                        );
                    } else {
                        this._state = VPN_STATE.DISCONNECTED;
                    }
                } catch (e) {
                    if (e instanceof Error) {
                        logError(e, 'Failed to disconnect from Cato VPN');
                        Main.notify(
                            _('Cato VPN'),
                            _('Failed to disconnect: ') + e.message,
                        );
                        this._state = VPN_STATE.ERROR;
                        this._errorMessage = e.message;
                    }
                } finally {
                    this._manualIntervention = false;
                    this._startStatusPolling();
                    this._updateUI();
                }
            });
        } catch (e) {
            if (e instanceof Error) {
                logError(e, 'Failed to stop Cato VPN');
                Main.notify(_('Cato VPN'), _('Failed to stop: ') + e.message);
                this._errorMessage = e.message;
            }
            this._state = VPN_STATE.ERROR;
            this._manualIntervention = false;
            this._updateUI();
            this._startStatusPolling();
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
                try {
                    if (!proc)
                        throw new Error('Failed to start systemctl process');
                    const [, stdout] = proc.communicate_utf8_finish(res);
                    const exitStatus = proc.get_exit_status();
                    const isActive =
                        exitStatus === 0 &&
                        stdout &&
                        stdout.toLowerCase().includes('active');
                    this._isDaemonRunning = !!isActive;
                    callback(isActive);
                } catch (e) {
                    if (e instanceof Error)
                        logError(e, 'Failed to check daemon status');
                    this._isDaemonRunning = false;
                    callback(false);
                }
            });
        } catch (e) {
            if (e instanceof Error) logError(e, 'Failed to execute systemctl');
            this._isDaemonRunning = false;
            callback(false);
        }
    }

    // Run a single status check and resolve when complete. This avoids overlapping checks.
    _checkStatusOnce(): Promise<void> {
        return new Promise((resolve) => {
            // If manual intervention is active, do nothing
            if (this._manualIntervention) {
                resolve();
                return;
            }

            // Ensure daemon is running first
            if (!this._isDaemonRunning) {
                const allowDaemonWaitState =
                    this._state !== VPN_STATE.CONNECTING &&
                    this._state !== VPN_STATE.CONNECTED;

                if (allowDaemonWaitState) {
                    this._state = VPN_STATE.WAITING_DAEMON;
                    this._updateUI();
                }

                this._checkDaemonStatus((isActive) => {
                    if (isActive) {
                        if (this._state === VPN_STATE.WAITING_DAEMON) {
                            this._state = VPN_STATE.DISCONNECTED;
                        }
                    } else if (allowDaemonWaitState) {
                        this._state = VPN_STATE.WAITING_DAEMON;
                    }

                    this._updateUI();
                    resolve();
                });
                return;
            }

            try {
                const proc = Gio.Subprocess.new(
                    ['cato-sdp', 'status'],
                    Gio.SubprocessFlags.STDOUT_PIPE |
                        Gio.SubprocessFlags.STDERR_PIPE,
                );

                proc.communicate_utf8_async(null, null, (proc, res) => {
                    try {
                        if (!proc)
                            throw new Error('Failed to start cato-sdp process');
                        const [, stdout, stderr] =
                            proc.communicate_utf8_finish(res);
                        const exitStatus = proc.get_exit_status();

                        if (exitStatus !== 0 && stderr) {
                            const errstr = stderr.toString().toLowerCase();
                            if (
                                errstr.includes('daemon') ||
                                errstr.includes('failed to initialize')
                            ) {
                                this._state = VPN_STATE.WAITING_DAEMON;
                                this._updateUI();
                                // let the daemon check pick this up on next run
                                resolve();
                                return;
                            }
                        }

                        if (stdout) {
                            const statusOutput = stdout.toString();
                            if (
                                statusOutput.includes('Connected') ||
                                statusOutput
                                    .toLowerCase()
                                    .includes('state_authenticated')
                            ) {
                                this._state = VPN_STATE.CONNECTED;
                            } else if (
                                statusOutput.includes('Connecting') ||
                                statusOutput
                                    .toLowerCase()
                                    .includes('connecting')
                            ) {
                                this._state = VPN_STATE.CONNECTING;
                            } else {
                                this._state = VPN_STATE.DISCONNECTED;
                            }
                        } else {
                            this._state = VPN_STATE.DISCONNECTED;
                        }

                        this._updateUI();
                    } catch (e) {
                        if (e instanceof Error) {
                            logError(e, 'Failed to parse Cato VPN status');
                            this._errorMessage = e.message;
                            this._state = VPN_STATE.ERROR;
                        }
                        this._updateUI();
                    } finally {
                        resolve();
                    }
                });
            } catch (e) {
                if (e instanceof Error) {
                    logError(e, 'Failed to start Cato VPN status check');
                    this._errorMessage =
                        _('Failed to execute cato-sdp: ') + e.message;
                    this._state = VPN_STATE.ERROR;
                }
                this._updateUI();
                resolve();
            }
        });
    }

    // Thin wrapper for external callers (keeps signature used by GLib timeout)
    _checkStatus() {
        // Start a run-to-completion check without overlapping
        // If the poller is active, it will call _checkStatusOnce itself; expose this for manual triggers
        if (this._manualIntervention) return true;
        void this._checkStatusOnce();
        return true;
    }

    _startStatusPolling() {
        // avoid double-starting
        if (this._statusPollRunning) return;
        this._stopStatusPolling();
        this._statusPollRunning = true;

        const intervalMs = STATUS_CHECK_INTERVAL * 1000;

        const run = async () => {
            if (this._manualIntervention) {
                this._statusPollRunning = false;
                return;
            }

            const start = GLib.get_monotonic_time();
            await this._checkStatusOnce();
            const elapsedMs = (GLib.get_monotonic_time() - start) / 1000; // micro->ms
            const delay = Math.max(0, intervalMs - Math.round(elapsedMs));

            this._timeoutId = GLib.timeout_add(
                GLib.PRIORITY_DEFAULT,
                delay,
                () => {
                    run();
                    return GLib.SOURCE_REMOVE;
                },
            );
        };

        run();
    }

    _stopStatusPolling() {
        if (this._timeoutId) {
            try {
                GLib.Source.remove(this._timeoutId);
            } catch {
                // ignore if already removed
            }
            this._timeoutId = null;
        }
        this._statusPollRunning = false;
    }

    destroy() {
        GLib.Source.remove(this._timeoutId!);
        super.destroy();
    }
}
