import GObject from 'gi://GObject';

import {
    Extension,
    gettext as _,
} from 'resource:///org/gnome/shell/extensions/extension.js';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {CatoVPNIndicator} from './components/indicator.js';

const CatoVPNIndicatorObject = GObject.registerClass(CatoVPNIndicator);

export default class CatoVPNExtension extends Extension {
    _indicator: CatoVPNIndicator | null = null;

    enable() {
        this._indicator = new CatoVPNIndicatorObject(
            0,
            _('Cato VPN Indicator'),
        );
        Main.panel.addToStatusArea(this.uuid, this._indicator);
    }

    disable() {
        this._indicator?.destroy();
        this._indicator = null;
    }
}
