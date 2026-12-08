/** Which audio devices to use. Pure logic over what `enumerateDevices` returns. */

export type DeviceInfo = Pick<MediaDeviceInfo, 'kind' | 'deviceId' | 'groupId' | 'label'>;

export interface Picked {
  /** For getUserMedia. */
  id: string;
  /** Changes when the device does. */
  key: string;
  name: string;
  groupId: string;
}

export interface ManualMic {
  id: string;
  /** Device ids can be reset; the label is the second way to find the device. */
  label: string;
}

export interface Choice {
  output: Picked | null;
  mic: Picked | null;
  /** The user chose a microphone that is not connected, so `mic` is the system default. */
  manualMissing: boolean;
}

/** Entries that only point at a real device. */
const ALIASES = ['default', 'communications'];
export const isReal = (d: DeviceInfo) => !ALIASES.includes(d.deviceId);

/** "AirPods Pro (Bluetooth)" -> "AirPods Pro" */
export function cleanName(label: string): string {
  const suffix =
    /\s*\((?:built-in|bluetooth|virtual|usb|aggregate|airplay|[\da-f]{4}:[\da-f]{4})\)\s*$/i;
  return label.replace(suffix, '').trim();
}

const picked = (d: DeviceInfo): Picked => ({
  id: d.deviceId,
  key: d.deviceId,
  name: cleanName(d.label),
  groupId: d.groupId,
});

/** The browser lists the system default as an alias, labelled "Default - AirPods Pro". */
function systemDefault(devices: DeviceInfo[], kind: MediaDeviceKind): Picked | null {
  const ofKind = devices.filter((d) => d.kind === kind);
  const real = ofKind.filter(isReal);
  const alias = ofKind.find((d) => d.deviceId === 'default');
  if (!alias) return real[0] ? picked(real[0]) : null;
  const named = (d: DeviceInfo) => !!d.label && alias.label.endsWith(d.label);
  const sameGroup = real.filter((d) => d.groupId && d.groupId === alias.groupId);
  const target = sameGroup.find(named) ?? real.find(named) ?? sameGroup[0];
  if (target) return picked(target);
  const name = cleanName(alias.label.replace(/^\S.*? - /, ''));
  return { id: 'default', key: `default:${alias.groupId}:${name}`, name, groupId: alias.groupId };
}

export function chooseDevices(devices: DeviceInfo[], manual: ManualMic): Choice {
  const mics = devices.filter((d) => d.kind === 'audioinput' && isReal(d));
  const chosen = manual.id
    ? (mics.find((d) => d.deviceId === manual.id) ??
      mics.find((d) => manual.label && d.label === manual.label))
    : undefined;
  return {
    output: systemDefault(devices, 'audiooutput'),
    mic: chosen ? picked(chosen) : systemDefault(devices, 'audioinput'),
    manualMissing: !!manual.id && !chosen,
  };
}

/** One headset for both: opening its microphone makes the OS reconfigure its output too. */
export function sameHeadset(mic: Picked | null, output: Picked | null): boolean {
  if (!mic || !output) return false;
  return (
    (!!mic.groupId && mic.groupId === output.groupId) || (!!mic.name && mic.name === output.name)
  );
}
