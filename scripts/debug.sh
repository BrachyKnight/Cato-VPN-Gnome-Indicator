#!/bin/sh -e

export G_MESSAGES_DEBUG=backtrace-warnings
export MUTTER_DEBUG_DUMMY_MODE_SPECS=2560x1600
export SHELL_DEBUG=backtrace-warnings

# Check if we need `mutter-devkit` (GNOME 49)
if [ "$(gnome-shell --version | awk '{print int($3)}')" -ge 49 ]; then
    dbus-run-session gnome-shell --devkit --wayland
else
    dbus-run-session gnome-shell --nested --wayland
fi

