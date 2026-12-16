import { pagesBuildConfiguration } from './configure.mjs';

try {
  for (const [name, value] of Object.entries(pagesBuildConfiguration(process.env))) console.log(`${name}=${value}`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
