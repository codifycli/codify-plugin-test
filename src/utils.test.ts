import { LinuxDistro } from '@codifycli/schemas';
import { describe, expect, it } from 'vitest';

import { distroMatches } from './utils.js';

describe('distroMatches', () => {
  it('matches a distribution and its family', () => {
    expect(distroMatches(LinuxDistro.UBUNTU, LinuxDistro.UBUNTU)).toBe(true);
    expect(distroMatches(LinuxDistro.FEDORA, LinuxDistro.UBUNTU)).toBe(false);
    expect(distroMatches(LinuxDistro.DEBIAN_BASED, LinuxDistro.UBUNTU)).toBe(true);
    expect(distroMatches(LinuxDistro.RPM_BASED, LinuxDistro.UBUNTU)).toBe(false);
    expect(distroMatches(LinuxDistro.RPM_BASED, LinuxDistro.FEDORA)).toBe(true);
  });
});
