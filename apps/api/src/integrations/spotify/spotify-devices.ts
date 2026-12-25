import { createHash } from "node:crypto";

import type { SpotifyOpenDeviceDto } from "@flowgraph/contracts";

import type { SpotifyDevice } from "./spotify-api.js";

/**
 * The account's devices, as the browser may know them — ADR-0014, amendment
 * on devices.
 */

/** What a FlowGraph tab is called among the account's devices, here and in Spotify. */
export const TAB_NAME = "FlowGraph tab";
/** Its type here. Spotify calls it a computer, like the app on one. */
const TAB_TYPE = "Tab";

/**
 * Any of the browser tabs that FlowGraph is open in. Play goes to one of them when
 * it is named, and is never sent there because nothing else is open: it would be
 * pressed in one window and heard from another.
 */
export const isTab = (device: SpotifyDevice) => device.name === TAB_NAME;

/** A device a command can be aimed at. */
export type TargetDevice = SpotifyDevice & { readonly id: string };

/**
 * Whether Spotify will take a command for this device.
 *
 * Restricted means it takes none from any app, in the reference's words. One
 * with no id cannot be named in a request.
 */
export function isControllable(device: SpotifyDevice): device is TargetDevice {
  return device.id !== null && !device.isRestricted;
}

/**
 * The name the browser uses for a device: a digest of Spotify's id for it.
 *
 * The same id gives the same reference, so nothing has to be remembered here
 * between the list and the Play that uses it, and a choice outlives a restart
 * of the API. It is good only against the account's own devices: a reference
 * to anything else matches nothing. Each workspace gets its own.
 */
export function deviceRef(workspaceId: string, deviceId: string): string {
  return createHash("sha256")
    .update(`flowgraph/spotify-device\n${workspaceId}\n${deviceId}`)
    .digest("base64url")
    .slice(0, 22);
}

export function toOpenDevice(workspaceId: string, device: SpotifyDevice): SpotifyOpenDeviceDto {
  // The id stops here.
  return {
    ref: device.id === null ? null : deviceRef(workspaceId, device.id),
    name: device.name,
    type: isTab(device) ? TAB_TYPE : device.type,
    isActive: device.isActive,
    isControllable: isControllable(device),
  };
}

const isComputer = (device: SpotifyDevice) =>
  device.type?.toLowerCase() === "computer" && !isTab(device);

/**
 * Where a press of Play goes when the DJ has not said.
 *
 * The active device; otherwise a computer, because the person pressing Play
 * is at one. Not to any other: a speaker that happens to be on is one to ask
 * about.
 */
export function pickDevice(devices: readonly SpotifyDevice[]): TargetDevice | null {
  const targets = devices.filter(isControllable).filter((device) => !isTab(device));

  return targets.find((device) => device.isActive) ?? targets.find(isComputer) ?? null;
}

/**
 * Where a start goes that nobody pressed, when the DJ has not said and has not
 * been shown either: to the only computer that is open. With another device
 * active, that is where the listener is, and it is not for the app to say.
 */
export function pickUnasked(devices: readonly SpotifyDevice[]): TargetDevice | null {
  const [computer, another] = devices.filter(isControllable).filter(isComputer);
  if (computer === undefined || another !== undefined) return null;
  return devices.some((device) => device.isActive && device.id !== computer.id) ? null : computer;
}
