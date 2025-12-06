export const VPN_STATE = {
    WAITING_DAEMON: 'WAITING_DAEMON',
    DISCONNECTED: 'DISCONNECTED',
    CONNECTING: 'CONNECTING',
    CONNECTED: 'CONNECTED',
    ERROR: 'ERROR',
} as const;

export type VPNState = (typeof VPN_STATE)[keyof typeof VPN_STATE];

export const extensionIcons = [
    'cato-vpn-connected-symbolic',
    'cato-vpn-connecting-symbolic',
    'cato-vpn-disconnected-symbolic',
    'cato-vpn-error-symbolic',
    'cato-vpn-waiting-symbolic',
] as const;

export type ExtensionIcon = (typeof extensionIcons)[number];
