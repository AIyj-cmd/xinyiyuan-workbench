import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readPrivateJson } from './model-settings.mjs';

const defaultConfig = join(homedir(), '.codex/xhs-production/素材源配置.json');

export async function readGeoPhotoSettings(stateDir, coverConfig = defaultConfig) {
  const {directory} = readPrivateJson(join(stateDir, 'geo-photo-source.json'), {directory: ''});
  const config = await readFile(coverConfig, 'utf8').then(JSON.parse).catch(() => null);
  const defaultDirectories = Array.isArray(config?.source_roots) ? config.source_roots.filter(path => typeof path === 'string' && path) : [];
  return {directory, defaultDirectories};
}
