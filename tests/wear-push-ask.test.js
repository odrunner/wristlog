import { describe, it, expect } from 'vitest';
import { wearPushAskShows } from '../wrotate_test.js';

// The notification question after a wear test starts: once, and only where the phone can
// still show the system's question.
const base = { authStatus: 'provisional', platform: 'ios', iosVersion: '2.11', asked: false, seen: false };
const shows = (over) => wearPushAskShows({ ...base, ...over });

describe('wearPushAskShows', () => {
  it('asks a member with quiet or undecided notifications', () => {
    expect(shows()).toBe(true);
    expect(shows({ authStatus: 'notDetermined' })).toBe(true);
  });
  it('does not ask one who already allowed or refused', () => {
    for (const authStatus of ['authorized', 'denied', undefined]) expect(shows({ authStatus })).toBe(false);
  });
  it('asks once', () => {
    expect(shows({ asked: true })).toBe(false);
    expect(shows({ seen: true })).toBe(false);
  });
  it('needs iOS 2.6; Android has no minimum', () => {
    expect(shows({ iosVersion: '2.5' })).toBe(false);
    expect(shows({ iosVersion: '2.6' })).toBe(true);
    expect(shows({ platform: 'android', iosVersion: undefined })).toBe(true);
  });
});
