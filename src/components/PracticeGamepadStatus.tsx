import type { GamepadStatus } from "../lib/useGamepad";

export const gamepadAnswerKeys = ["A", "B", "X", "Y"];
export const gamepadAnswerPositions = ["bottom", "right", "left", "top"];

export function PracticeGamepadStatus({ status }: { status: GamepadStatus }) {
  const message = status === "connected" ? "手柄已连接"
    : status === "unmapped" ? "手柄按键未识别，请切换到标准模式"
    : status === "unavailable" ? "当前浏览器无法读取手柄"
    : "连接手柄后，按任意键启用";
  return <span className="sr-only" role="status" data-gamepad-status={status}>{message}</span>;
}
