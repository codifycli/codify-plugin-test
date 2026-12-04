import { LinuxDistro, ResourceConfig, ResourceOs, StringIndexedObject } from '@codifycli/schemas';
import fs from 'node:fs';
import os from 'node:os';

const DEBIAN_BASED_DISTROS: LinuxDistro[] = [
  LinuxDistro.DEBIAN,
  LinuxDistro.UBUNTU,
  LinuxDistro.MINT,
  LinuxDistro.POP_OS,
  LinuxDistro.ELEMENTARY_OS,
  LinuxDistro.KALI,
];

const RPM_BASED_DISTROS: LinuxDistro[] = [
  LinuxDistro.FEDORA,
  LinuxDistro.CENTOS,
  LinuxDistro.RHEL,
  LinuxDistro.AMAZON_LINUX,
  LinuxDistro.OPENSUSE,
  LinuxDistro.SUSE,
];

export function splitUserConfig<T extends StringIndexedObject>(
  config: ResourceConfig & T
): { parameters: T; coreParameters: ResourceConfig } {
  const coreParameters = {
    type: config.type,
    ...(config.name ? { name: config.name } : {}),
    ...(config.dependsOn ? { dependsOn: config.dependsOn } : {}),
    ...(config.os ? { os: config.os } : {}),
    ...(config.distro ? { distro: config.distro } : {})
  };

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { type, name, dependsOn, os, distro, ...parameters } = config;

  return {
    parameters: parameters as T,
    coreParameters,
  };
}

/**
 * Whether a config applies to this machine, like the CLI's os and distro filters: `os` must include the current OS,
 * and on Linux `distro` must match the current distribution (`debian-based` / `rpm-based` match their families).
 * `distro` is ignored on other OSes and when the distribution is unknown.
 */
export function appliesToCurrentPlatform(config: Pick<ResourceConfig, 'distro' | 'os'>): boolean {
  if (config.os && config.os.length > 0 && !config.os.includes(getPlatformOs())) {
    return false;
  }

  if (!config.distro || config.distro.length === 0 || os.platform() !== 'linux') {
    return true;
  }

  const current = getLinuxDistro();
  return !current || config.distro.some((d) => distroMatches(d, current));
}

export function getLinuxDistro(): LinuxDistro | undefined {
  for (const candidate of ['/etc/os-release', '/usr/lib/os-release']) {
    let osRelease: string;
    try {
      osRelease = fs.readFileSync(candidate, 'utf8');
    } catch {
      continue;
    }

    for (const line of osRelease.split('\n')) {
      if (line.startsWith('ID=')) {
        const distroId = line.slice(3).trim().replaceAll('"', '');
        return Object.values(LinuxDistro).includes(distroId as LinuxDistro) ? distroId as LinuxDistro : undefined;
      }
    }
  }

  return undefined;
}

export function distroMatches(filter: LinuxDistro, current: LinuxDistro): boolean {
  if (filter === LinuxDistro.DEBIAN_BASED) {
    return DEBIAN_BASED_DISTROS.includes(current);
  }

  if (filter === LinuxDistro.RPM_BASED) {
    return RPM_BASED_DISTROS.includes(current);
  }

  return filter === current;
}

export function getPlatformOs(): ResourceOs{
  const currOs = os.platform();
  switch (currOs) {
    case 'darwin': {
      return ResourceOs.MACOS;
    }

    case 'linux': {
      return ResourceOs.LINUX;
    }

    case 'win32': {
      return ResourceOs.WINDOWS;
    }

    default: {
      throw new Error(`Unsupported OS: ${currOs}`);
    }
  }
}
