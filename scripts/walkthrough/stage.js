import { tmpdir } from 'node:os';
import path from 'node:path';

// Helpers that make a recorded page watchable: a caption bar, a ring where each tap lands, slow typing.

/** Set by record.js when a voice is available: `speak(text)` resolves once the line is ready, with its length. */
export const narrator = { speak: null, cues: [] };

export const SIZES = {
  laptop: { width: 1280, height: 800 },
  tablet: { width: 800, height: 1180 },
  screen: { width: 1280, height: 800 },
};

/** A recorded browser context for one device. `state` carries its cookies over from an earlier step. */
export async function device(browser, base, kind, state) {
  const size = SIZES[kind];
  const context = await browser.newContext({
    baseURL: base, viewport: size, deviceScaleFactor: 1, timezoneId: 'America/Toronto', locale: 'en-CA',
    serviceWorkers: 'block', recordVideo: { dir: path.join(tmpdir(), 'ff-walkthrough-frames'), size },
    storageState: state ?? { cookies: [], origins: [] },
    hasTouch: kind === 'tablet', isMobile: kind === 'tablet',
  });
  const page = await context.newPage();
  // The clip's clock starts here, so voice cues line up with the video.
  page.bornAt = Date.now();
  page.on('dialog', (d) => d.accept());
  // The caption survives reloads: it's drawn again on each load.
  page.on('load', () => { if (page.captionText) paint(page).catch(() => {}); });
  return { context, page, size, kind };
}

// With a voice, the spoken caption already holds each result on screen, so the extra pauses shrink.
export const pause = (page, ms = 1200) => page.waitForTimeout(narrator.speak ? ms * 0.35 : ms);

/** Shows `text` in a bar at the bottom of the page, with an optional label on the left like "Kid's tablet". */
export async function caption(page, text, label) {
  page.captionText = text;
  if (label !== undefined) page.captionLabel = label;
  await paint(page);
  if (!narrator.speak) return pause(page, 900);
  const { file, seconds } = await narrator.speak(text);
  narrator.cues.push({ at: Date.now(), file });
  await page.waitForTimeout(seconds * 1000 + 200);
}

function paint(page) {
  return page.evaluate(([text, label]) => {
    let bar = document.getElementById('wt-caption');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'wt-caption';
      bar.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483647;max-width:min(88vw,900px);'
        + 'padding:14px 22px;border-radius:14px;background:rgba(20,24,33,.9);color:#fff;font:600 22px/1.35 system-ui,sans-serif;'
        + 'box-shadow:0 8px 28px rgba(0,0,0,.3);pointer-events:none;text-align:center';
      document.documentElement.append(bar);
    }
    bar.innerHTML = '';
    if (label) {
      const tag = document.createElement('div');
      tag.textContent = label;
      tag.style.cssText = 'font:700 13px/1 system-ui,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:#f6c344;margin-bottom:6px';
      bar.append(tag);
    }
    bar.append(document.createTextNode(text));
  }, [page.captionText, page.captionLabel ?? '']);
}

/** Draws a ring where the tap lands, then clicks. */
export async function tap(locator, options) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  if (box) {
    await locator.page().evaluate(({ x, y }) => {
      const ring = document.createElement('div');
      ring.style.cssText = `position:fixed;left:${x - 22}px;top:${y - 22}px;width:44px;height:44px;border-radius:50%;`
        + 'border:4px solid #f6c344;background:rgba(246,195,68,.25);z-index:2147483646;pointer-events:none;transition:all .5s ease-out';
      document.documentElement.append(ring);
      requestAnimationFrame(() => requestAnimationFrame(() => { ring.style.transform = 'scale(1.6)'; ring.style.opacity = '0'; }));
      setTimeout(() => ring.remove(), 700);
    }, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
    await locator.page().waitForTimeout(350);
  }
  await locator.click(options);
}

/** Types into a field a key at a time, so the viewer can read it. */
export async function type(locator, text) {
  await tap(locator);
  await locator.fill('');
  await locator.pressSequentially(text, { delay: 55 });
}

/** Taps a PIN on the keypad in `scope`. */
export async function pin(scope, digits) {
  for (const d of digits) await tap(scope.getByRole('button', { name: d, exact: true }));
}
