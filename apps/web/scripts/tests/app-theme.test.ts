import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStore } from 'jotai/vanilla';

import { readAppTheme, syncAppTheme } from '../../lib/apps/theme';
import { DEFAULT_SQL_EDITOR_SETTINGS, sqlEditorSettingsAtom } from '../../shared/stores/sql-editor-settings.store';

test('a live frame follows typography, scaled themes and editor preferences without receiving arbitrary CSS', t => {
    const classes = new Set<string>();
    const tokens: Record<string, string> = {
        '--spacing': '.25rem',
        '--control-spacing': '0.222222rem',
        '--primary': '#445566',
        '--sidebar-accent': '#dbeafe',
        '--chart-3': '#2580ff',
        '--ring': '#446688',
        '--text-sm': '.8rem',
        '--text-sm--line-height': 'calc(1.25 / .875)',
        '--font-mono': '"__fontMono_a07c2d", "__fontMono_Fallback_a07c2d"',
        '--radius': '.6rem',
        'font-synthesis-weight': 'none',
        '--private': 'internal',
    };
    const style = {
        fontFamily: 'fontSans, "fontSans Fallback"',
        fontSize: '18px',
        fontWeight: '400',
        lineHeight: '27px',
        getPropertyValue: (key: string) => tokens[key] ?? '',
    };
    const media = new EventTarget();
    let notify: (() => void) | undefined;
    const globals = {
        document: { body: {}, documentElement: { classList: { contains: (key: string) => classes.has(key) } } },
        getComputedStyle: () => style,
        matchMedia: () => media,
        localStorage: { getItem: () => null, setItem: () => {} },
        MutationObserver: class {
            constructor(callback: () => void) {
                notify = callback;
            }
            observe() {}
            disconnect() {
                notify = undefined;
            }
        },
    };
    for (const [name, value] of Object.entries(globals)) {
        const previous = Object.getOwnPropertyDescriptor(globalThis, name);
        Object.defineProperty(globalThis, name, { configurable: true, value });
        t.after(() => {
            if (previous) Object.defineProperty(globalThis, name, previous);
            else Reflect.deleteProperty(globalThis, name);
        });
    }
    const store = createStore();
    const channel = new MessageChannel();
    const updates: ReturnType<typeof readAppTheme>[] = [];
    t.mock.method(channel.port1, 'postMessage', (event: ReturnType<typeof readAppTheme>) => updates.push(event));
    const stop = syncAppTheme(channel.port1, store);
    const current = () => updates.at(-1)!.themeTokens;
    assert.equal(current()['--font-sans'], style.fontFamily);
    assert.equal(current()['--font-mono'], '"fontMono", "fontMono Fallback"');
    assert.equal(current()['--app-font-size'], '18px');
    assert.equal(current()['--app-line-height'], '1.5');
    assert.equal(current()['--control-spacing'], '0.222222rem');
    assert.equal(current()['--text-sm--line-height'], String(1.25 / 0.875));
    assert.ok(!('--private' in current()));
    notify?.();
    assert.equal(updates.length, 1);
    assert.equal(current()['--sidebar-accent'], '#dbeafe');
    assert.equal(current()['--chart-3'], '#2580ff');
    tokens['--primary'] = '#747474';
    tokens['--control-spacing'] = '.2rem';
    tokens['--radius'] = '0px';
    tokens['--app-shadow'] = 'none';
    style.fontSize = '20px';
    notify?.();
    assert.equal(updates.length, 2);
    assert.equal(updates.at(-1)?.theme, 'light');
    assert.equal(current()['--primary'], '#747474');
    assert.equal(current()['--control-spacing'], '.2rem');
    assert.equal(current()['--app-font-size'], '20px');
    assert.equal(current()['--radius'], '0px');
    assert.equal(current()['--app-shadow'], 'none');
    classes.add('dark');
    delete tokens['--control-spacing'];
    delete tokens['--app-shadow'];
    tokens['--ring'] = '#dceeff';
    notify?.();
    assert.equal(updates.at(-1)?.theme, 'dark');
    assert.equal(current()['--ring'], '#dceeff');
    assert.equal(current()['--app-shadow'], undefined);
    assert.equal(current()['--control-spacing'], tokens['--spacing']);
    tokens['--text-sm'] = '.875rem';
    media.dispatchEvent(new Event('change'));
    assert.equal(current()['--text-sm'], '.875rem');
    store.set(sqlEditorSettingsAtom, { ...DEFAULT_SQL_EDITOR_SETTINGS, fontSize: 16, lineHeight: 1.75, fontFamilyPreset: 'custom', customFontFamily: 'url(https://example.org)' });
    assert.equal(current()['--editor-font-family'], undefined);
    assert.equal(current()['--editor-font-size'], '16px');
    assert.equal(current()['--editor-line-height'], '28px');
    stop();
    assert.equal(notify, undefined);
    const count = updates.length;
    store.set(sqlEditorSettingsAtom, DEFAULT_SQL_EDITOR_SETTINGS);
    media.dispatchEvent(new Event('change'));
    assert.equal(updates.length, count);
    channel.port1.close();
    channel.port2.close();
});
