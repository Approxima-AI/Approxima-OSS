import { SessionStatus, type DeviceInfo } from "./types";

export const DEVICE_INFO: DeviceInfo = { osName: process.platform === "darwin" ? "macOS" : "Linux", osVersion: "local", deviceName: "web-runner" };

export const TERMINAL_STATUSES: ReadonlySet<SessionStatus> = new Set<SessionStatus>([
  SessionStatus.Error,
  SessionStatus.Stopped,
  SessionStatus.Timeout,
  SessionStatus.Passed,
  SessionStatus.Failed,
]);
