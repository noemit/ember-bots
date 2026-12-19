import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { contrastTextForHex } from '../src/blob/contrast';
import { blobForegroundColor } from '../src/blob/color';
import { PermissionRulesButton } from '../src/components/PermissionRules';

describe('bot color contrast and header cleanup', () => {
  test('contrastTextForHex picks dark ink on bright yellow and light ink on dark red/blue', () => {
    expect(contrastTextForHex('#eab308')).toBe('#111827');
    expect(contrastTextForHex('#9e1614')).toBe('#ffffff');
    expect(contrastTextForHex('#1d4ed8')).toBe('#ffffff');
    expect(contrastTextForHex('#f5e6a3')).toBe('#111827');
  });

  test('blobForegroundColor returns contrast text for custom hex and var(--blob-N-fg) for indexed colors', () => {
    expect(blobForegroundColor('buddy', { colorSeed: 'a', color: '#eab308' })).toBe('#111827');
    expect(blobForegroundColor('buddy', { colorSeed: 'a', colorIndex: 4 })).toBe('var(--blob-4-fg)');
  });

  test('PermissionRulesButton hides itself when rules are zero/unloaded', () => {
    const html = renderToStaticMarkup(<PermissionRulesButton instanceId="pi:local" sessionId="1" />);
    expect(html).toBe('');
  });
});
