import { useEffect, useLayoutEffect, useRef, useState } from "react";

export type GamepadStatus = "disconnected" | "connected" | "unmapped" | "unavailable";
export type GamepadControl = "a" | "b" | "x" | "y" | "lb" | "rb" | "lt";
export type GamepadDiagnosticEntry = {
  timestamp: string;
  event: string;
  status: GamepadStatus;
  context: string;
  focused: boolean;
  visible: boolean;
  gamepad: { id: string; index: number; mapping: string; connected: boolean } | null;
  buttons: { index: number; control: GamepadControl | null; pressed: boolean; value: number }[];
  axes: { index: number; value: number }[];
  control?: GamepadControl;
  buttonIndex?: number;
  previousContext?: string;
  nextContext?: string;
  reason?: string;
  previousStatus?: GamepadStatus;
};

// The browser's standard mapping uses Xbox button positions.
const controls: GamepadControl[] = ["a", "b", "x", "y", "lb", "rb", "lt"];

export function useGamepad({ enabled, contextKey, contextLabel, diagnosticsEnabled = false, onDiagnostic, onPress }: {
  enabled: boolean;
  contextKey: string;
  contextLabel: string;
  diagnosticsEnabled?: boolean;
  onDiagnostic?: (entry: GamepadDiagnosticEntry) => void;
  onPress: (control: GamepadControl) => void;
}) {
  const [status, setStatus] = useState<GamepadStatus>("disconnected");
  const current = useRef({ contextKey, contextLabel, diagnosticsEnabled, onDiagnostic, onPress });
  useLayoutEffect(() => {
    current.current = { contextKey, contextLabel, diagnosticsEnabled, onDiagnostic, onPress };
  }, [contextKey, contextLabel, diagnosticsEnabled, onDiagnostic, onPress]);

  useEffect(() => {
    if (!enabled) return;

    let frame = 0;
    let identity = "";
    let lastContext = current.current.contextKey;
    let lastContextLabel = current.current.contextLabel;
    let lastStatus: GamepadStatus | null = null;
    let lastGate = "";
    let lastButtonSignature = "";
    let lastAxisSignature = "";
    let observedPad: Gamepad | null = null;
    let armed = false;

    function record(event: string, pad = observedPad, extra: Partial<GamepadDiagnosticEntry> = {}) {
      const active = current.current;
      if (!active.diagnosticsEnabled || !active.onDiagnostic) return;
      const buttons = pad ? Array.from(pad.buttons).flatMap((button, index) => {
        if (!button || (!button.pressed && button.value <= 0.05)) return [];
        return [{
          index,
          control: controls[index] ?? null,
          pressed: button.pressed,
          value: Math.round(button.value * 100) / 100,
        }];
      }) : [];
      const axes = pad ? Array.from(pad.axes).flatMap((value, index) => {
        const rounded = Math.round(value * 100) / 100;
        return Math.abs(rounded) > 0.05 ? [{ index, value: rounded }] : [];
      }) : [];
      active.onDiagnostic({
        timestamp: new Date().toISOString(),
        event,
        status: lastStatus ?? "disconnected",
        context: active.contextLabel,
        focused: document.hasFocus(),
        visible: !document.hidden,
        gamepad: pad ? { id: pad.id, index: pad.index, mapping: pad.mapping, connected: pad.connected } : null,
        buttons,
        axes,
        ...extra,
      });
    }

    function updateStatus(next: GamepadStatus, pad: Gamepad | null) {
      if (next === lastStatus) return;
      const previousStatus = lastStatus ?? undefined;
      lastStatus = next;
      setStatus(next);
      record("status_changed", pad, { status: next, previousStatus });
    }

    if (typeof navigator.getGamepads !== "function") {
      updateStatus("unavailable", null);
      record("gamepad_api_unavailable", null, { reason: "navigator.getGamepads is unavailable" });
      return;
    }

    function poll() {
      let pads: (Gamepad | null)[];
      try {
        pads = Array.from(navigator.getGamepads());
      } catch (error) {
        updateStatus("unavailable", observedPad);
        record("gamepad_read_error", observedPad, {
          reason: error instanceof Error ? error.name : "unknown error",
        });
        return;
      }
      const connectedPad = pads.find(candidate => candidate?.connected) ?? null;
      const pad = pads.find(candidate => candidate?.connected && candidate.mapping === "standard") ?? null;
      observedPad = pad ?? connectedPad;
      updateStatus(pad ? "connected" : connectedPad ? "unmapped" : "disconnected", observedPad);

      const nextIdentity = observedPad ? `${observedPad.index}:${observedPad.id}:${observedPad.mapping}` : "";
      if (identity !== nextIdentity || lastContext !== current.current.contextKey) {
        if (identity !== nextIdentity) {
          record("gamepad_changed", observedPad, { reason: identity ? "device or mapping changed" : "device detected" });
        }
        if (lastContext !== current.current.contextKey) {
          record("context_changed", pad, { previousContext: lastContextLabel, nextContext: current.current.contextLabel });
          lastContextLabel = current.current.contextLabel;
        }
        armed = false;
        identity = nextIdentity;
        lastContext = current.current.contextKey;
      }

      const activeButtons = observedPad ? Array.from(observedPad.buttons).flatMap((button, index) => (
        button && (button.pressed || button.value > 0.05)
          ? [{ index, pressed: button.pressed, value: Math.round(button.value * 100) / 100 }]
          : []
      )) : [];
      const buttonSignature = JSON.stringify(activeButtons);
      if (buttonSignature !== lastButtonSignature) {
        record(activeButtons.length ? "buttons_changed" : "buttons_released", observedPad);
        lastButtonSignature = buttonSignature;
      }

      const activeAxes = observedPad ? Array.from(observedPad.axes).flatMap((value, index) => {
        const rounded = Math.round(value * 100) / 100;
        return Math.abs(rounded) > 0.05 ? [{ index, value: rounded }] : [];
      }) : [];
      const axisSignature = JSON.stringify(activeAxes);
      if (axisSignature !== lastAxisSignature) {
        record("axes_changed", observedPad);
        lastAxisSignature = axisSignature;
      }

      const gate = !connectedPad ? "disconnected"
        : !pad ? "mapping_unavailable"
          : document.hidden ? "hidden"
            : !document.hasFocus() ? "unfocused" : "ready";
      if (gate !== lastGate) {
        record("input_gate_changed", observedPad, { reason: gate });
        lastGate = gate;
      }
      if (gate !== "ready" || !pad) {
        armed = false;
      } else {
        const pressed = controls.filter((_, index) => pad.buttons[index]?.pressed);
        if (!pressed.length) {
          if (!armed) {
            armed = true;
            record("input_armed", pad);
          }
        } else if (armed) {
          armed = false;
          const control = pressed[0];
          record("control_dispatched", pad, { control, buttonIndex: controls.indexOf(control) });
          current.current.onPress(control);
        }
      }
      frame = window.requestAnimationFrame(poll);
    }

    function disarm(reason: string, pad = observedPad) {
      armed = false;
      record("input_disarmed", pad, { reason });
    }
    function onGamepadConnected(event: GamepadEvent) {
      observedPad = event.gamepad;
      disarm("gamepadconnected", event.gamepad);
    }
    function onGamepadDisconnected(event: GamepadEvent) {
      disarm("gamepaddisconnected", event.gamepad);
    }
    const onBlur = () => disarm("window blur");
    const onFocus = () => disarm("window focus");
    const onVisibilityChange = () => disarm(`visibility changed: ${document.hidden ? "hidden" : "visible"}`);

    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    window.addEventListener("gamepadconnected", onGamepadConnected);
    window.addEventListener("gamepaddisconnected", onGamepadDisconnected);
    document.addEventListener("visibilitychange", onVisibilityChange);
    frame = window.requestAnimationFrame(poll);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("gamepadconnected", onGamepadConnected);
      window.removeEventListener("gamepaddisconnected", onGamepadDisconnected);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [enabled]);

  return status;
}
