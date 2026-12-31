import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { DOCUMENTS_ROOT, documentRelativePath, resolveStoredPath } from './storage.js';

describe('document storage root', () => {
  it('лежит в <repo>/var/documents и разрешает сохранённый относительный путь', () => {
    expect(DOCUMENTS_ROOT).toMatch(/[\\/]var[\\/]documents$/u);

    const relative = documentRelativePath('company-1', 'doc-1', 'pdf');
    expect(relative).toBe('var/documents/company-1/doc-1.pdf');
    expect(resolveStoredPath(relative)).toBe(join(DOCUMENTS_ROOT, 'company-1', 'doc-1.pdf'));
  });

  it('не позволяет выйти за пределы var/documents', () => {
    expect(() => resolveStoredPath('../../../etc/passwd')).toThrow('Недопустимый путь документа');
    expect(() => resolveStoredPath('var/../etc/passwd')).toThrow('Недопустимый путь документа');
  });
});
