import { cloudStatus, pendingCloudDeletes, subscribeCloud, syncOn } from '../core/cloud.js';
import { isGuest, me } from '../core/store.js';
import { LANG, t } from '../i18n/core.js';
import { esc } from '../util.js';

/** Why a sync needs attention, in words a learner can act on. @type {Record<string, import('../../types/app').TextKey>} */
const REASONS = {
  'not yours': 'cloud.error.credentials', locked: 'cloud.error.locked', deleted: 'cloud.error.deleted',
  'too large': 'cloud.error.large', 'bad record': 'cloud.error.large', 'local storage': 'cloud.error.storage',
};
/** @param {number} time */
function ago(time) {
  const minutes = Math.floor((Date.now() - time) / 60000);
  if (minutes < 1) return t('cloud.justNow');
  const format = new Intl.RelativeTimeFormat(LANG === 'ar' ? 'ar-u-nu-latn' : LANG, { numeric: 'auto' });
  if (minutes < 60) return format.format(-minutes, 'minute');
  return minutes < 1440 ? format.format(-Math.floor(minutes / 60), 'hour') : format.format(-Math.floor(minutes / 1440), 'day');
}
/** @param {string} id */
function statusHtml(id) {
  const { state, error, at } = cloudStatus(id);
  // Unsent work is normal between two syncs, so it is a note and not a warning.
  const behind = state === 'pending' && !!at;
  const when = at && (state === 'saved' || behind) ? ' <span class="muted">· ' + esc(ago(at)) + '</span>' : '';
  const detail = behind ? t('cloud.newer') : state === 'offline' ? t('cloud.offlineHint')
    : state === 'error' ? t(REASONS[error || ''] || 'cloud.error.unreachable') + ' <bdi class="synccode">[' + esc(error || 'network') + ']</bdi>' : '';
  return '<span class="syncline"><span class="syncdot ' + (behind ? 'saved' : state) + '" aria-hidden="true"></span><b>' +
    t(state === 'error' ? 'cloud.problem' : behind ? 'cloud.saved' : `cloud.${state}`) + '</b>' + when + '</span>' +
    (detail ? '<span class="small muted syncwhy">' + detail + '</span>' : '');
}
/** Syncing is automatic, so this only says where things stand. @param {string} id */
export function cloudPanel(id) {
  if (!syncOn || isGuest(id)) return '';
  return '<div class="syncbox" role="status" aria-live="polite" data-cloud-status="' + esc(id) + '">' + statusHtml(id) + '</div>';
}
export function cloudDeleteNote() {
  if (!syncOn) return '';
  return '<p class="small note" role="status" data-cloud-deletes' + (pendingCloudDeletes() ? '' : ' hidden') + '>' +
    t('cloud.deletes') + '</p>';
}
/** A small red dot on the student's name pill while this student's sync is failing, so a problem is not hidden in Profile. */
function markPill() {
  const pill = document.getElementById('whoBtn');
  const student = me();
  if (!pill) return;
  const failing = !!student && syncOn && !isGuest(student.id) && cloudStatus(student.id).state === 'error';
  pill.classList.toggle('sync-error', failing);
}
function update() {
  markPill();
  for (const element of document.querySelectorAll('[data-cloud-status]')) {
    const html = statusHtml(element.getAttribute('data-cloud-status') || '');
    if (element.innerHTML !== html) element.innerHTML = html;
  }
  for (const element of document.querySelectorAll('[data-cloud-deletes]')) {
    if (element instanceof HTMLElement) element.hidden = pendingCloudDeletes() === 0;
  }
}
subscribeCloud(update);
/* "2 minutes ago" moves on while Profile stays open */
if (syncOn) setInterval(update, 30000);
