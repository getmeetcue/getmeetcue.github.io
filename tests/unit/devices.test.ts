import { describe, expect, it } from 'vitest';
import {
  chooseDevices,
  cleanName,
  type DeviceInfo,
  sameHeadset,
} from '../../src/renderer/src/audio/devices';

const dev = (kind: 'in' | 'out', deviceId: string, label: string, groupId = deviceId) =>
  ({ kind: kind === 'in' ? 'audioinput' : 'audiooutput', deviceId, label, groupId }) as DeviceInfo;

const builtIn = [
  dev('in', 'mic', 'MacBook Air Microphone (Built-in)', 'mac'),
  dev('out', 'spk', 'MacBook Air Speakers (Built-in)', 'mac'),
];
const airpods = [
  dev('in', 'ap-in', 'AirPods Pro (Bluetooth)', 'ap'),
  dev('out', 'ap-out', 'AirPods Pro (Bluetooth)', 'ap'),
];
const wired = [dev('out', 'jack', 'External Headphones (Built-in)', 'jack')];
/** The aliases for what is the default in the system. */
const defaults = (i: DeviceInfo, o: DeviceInfo) => [
  dev('in', 'default', `Default - ${i.label}`, i.groupId),
  dev('out', 'default', `Default - ${o.label}`, o.groupId),
];
const none = { id: '', label: '' };
const summary = (devices: DeviceInfo[], manual = none) => {
  const c = chooseDevices(devices, manual);
  return [c.output?.name, c.mic?.name, c.mic?.id, c.manualMissing];
};

describe('chooseDevices', () => {
  it('follows the system default', () => {
    const all = [...builtIn, ...airpods];
    expect(summary([...defaults(builtIn[0]!, builtIn[1]!), ...all])).toEqual([
      'MacBook Air Speakers',
      'MacBook Air Microphone',
      'mic',
      false,
    ]);
    expect(summary([...defaults(airpods[0]!, airpods[1]!), ...all])).toEqual([
      'AirPods Pro',
      'AirPods Pro',
      'ap-in',
      false,
    ]);
  });

  it('takes the built-in microphone with headphones that have none', () => {
    const all = [...defaults(builtIn[0]!, wired[0]!), ...builtIn, ...wired];
    expect(summary(all)).toEqual(['External Headphones', 'MacBook Air Microphone', 'mic', false]);
  });

  it('prefers the manual choice, while the output still follows the system', () => {
    const all = [...defaults(airpods[0]!, airpods[1]!), ...builtIn, ...airpods];
    const manual = { id: 'mic', label: builtIn[0]!.label };
    expect(summary(all, manual)).toEqual(['AirPods Pro', 'MacBook Air Microphone', 'mic', false]);
  });

  it('finds the manual choice by its label when its id has changed', () => {
    const all = [...defaults(airpods[0]!, airpods[1]!), ...builtIn, ...airpods];
    expect(summary(all, { id: 'old-id', label: builtIn[0]!.label })[2]).toBe('mic');
  });

  it('falls back to the default when the chosen one is unplugged, and returns to it', () => {
    const manual = { id: 'ap-in', label: airpods[0]!.label };
    const without = [...defaults(builtIn[0]!, builtIn[1]!), ...builtIn];
    expect(summary(without, manual).slice(2)).toEqual(['mic', true]);
    expect(summary([...without, ...airpods], manual).slice(2)).toEqual(['ap-in', false]);
  });

  it('changes the key only when the device changes', () => {
    const key = (d: DeviceInfo[]) => chooseDevices(d, none).output?.key;
    const before = [...defaults(builtIn[0]!, builtIn[1]!), ...builtIn];
    expect(key([...before, ...airpods])).toBe(key(before)); // plugged in, not switched to
    expect(key([...defaults(airpods[0]!, airpods[1]!), ...builtIn, ...airpods])).not.toBe(
      key(before),
    );
  });

  it('tells apart two devices of one group by their names', () => {
    const a = dev('out', 'a', 'Headphones', 'g');
    const b = dev('out', 'b', 'Speakers', 'g');
    expect(summary([dev('out', 'default', 'По умолчанию - Speakers', 'g'), a, b])[0]).toBe(
      'Speakers',
    );
  });

  it('copes with no devices, no aliases, and an alias that matches nothing', () => {
    expect(summary([])).toEqual([undefined, undefined, undefined, false]);
    expect(summary(builtIn)[0]).toBe('MacBook Air Speakers');
    const odd = chooseDevices([dev('in', 'default', 'Default - Mystery', '')], none);
    expect(odd.mic).toMatchObject({ id: 'default', name: 'Mystery' });
  });
});

it('cleans names', () => {
  expect(cleanName('USB Mic (046d:0a38)')).toBe('USB Mic');
  expect(cleanName('Микрофон (яблофон)')).toBe('Микрофон (яблофон)');
});

it('recognizes one headset used both ways', () => {
  const on = chooseDevices([...defaults(airpods[0]!, airpods[1]!), ...airpods], none);
  expect(sameHeadset(on.mic, on.output)).toBe(true);
  const mixed = chooseDevices(
    [...defaults(builtIn[0]!, airpods[1]!), ...builtIn, ...airpods],
    none,
  );
  expect(sameHeadset(mixed.mic, mixed.output)).toBe(false);
});
