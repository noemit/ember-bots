import { describe, expect, test } from 'bun:test';
import { SETTINGS_SECTIONS, settingsSection } from '../src/lib/settingsNavigation';
describe('Settings destinations', () => {
  test('keeps old navigation entrypoints useful without a General junk drawer', () => {
    expect(settingsSection('general')).toBe('appearance');
    expect(settingsSection('instances')).toBe('computers');
    expect(settingsSection('unknown')).toBe('providers');
  });
  test('has exactly six real destinations, including machines/containers and updates', () => {
    expect(SETTINGS_SECTIONS).toHaveLength(6);
    expect(SETTINGS_SECTIONS.find(section => section.id === 'computers')?.label).toBe('Machines/Containers');
    expect(SETTINGS_SECTIONS.find(section => section.id === 'updates')?.label).toBe('Updates');
    for (const section of SETTINGS_SECTIONS) expect(settingsSection(section.id)).toBe(section.id);
  });
});
