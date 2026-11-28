import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function isMain(url) {
  return process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === url;
}

export async function printResult(action) {
  try {
    console.log(JSON.stringify(await action()));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
