import type { TestProject } from 'vitest/node';
import { createTestDatabase } from './databases';

declare module 'vitest' {
  export interface ProvidedContext {
    template: string;
  }
}

/** Migrates one database; each test file then gets its own fast copy of it. */
export default async function setup(project: TestProject) {
  const template = await createTestDatabase();
  project.provide('template', template.name);
  return template.drop;
}
