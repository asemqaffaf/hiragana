import { showTab } from '../core/nav.js';
import { PL, PLEN, curDay, dayNumber, focusKana } from '../core/plan.js';
import { renderAll } from '../core/render-all.js';
import { me, state } from '../core/store.js';
import { resetProgress, setDayComplete, setStartDate } from '../core/progress.js';
import { ui } from '../core/ui-state.js';

import { isLessonStep, lessonSteps } from '../core/lesson.js';
import { runStep } from './lesson.js';
import { kb } from '../ui/letter-button.js';
import { presentSheet } from '../ui/sheet.js';
import { closeSheet } from '../ui/sheet-state.js';
import { isSpread } from '../ui/spread.js';
import { replay } from '../core/motion.js';
import { byline } from './language.js';
import { t } from '../i18n/core.js';
import { fmt } from '../i18n/helpers.js';
import { $, $$, addDays, esc, must, todayISO } from '../util.js';

const CHEVRON = '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>';
const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

/** @param {string[]} list @param {boolean} dense */
function kanaSquares(list, dense) {
  return (
    '<div class="focus' +
    (dense ? ' dense' : '') +
    (list.some((k) => k.length === 2) ? ' yo' : '') +
    '">' +
    list.map((k) => kb(k)).join('') +
    '</div>'
  );
}
/** What one plan day teaches, its tasks, and the way to mark it done or not. @param {number} day @param {string} letters the letters, as markup */
function dayHtml(day, letters) {
  const plan = PL()[day - 1],
    doneOn = state.done[day];
  return (
    '<div class="dsh"><h3 class="dsh-title">' +
    t('plan.prevDay', { n: day, title: esc(plan.t) }) +
    '</h3><p class="dsh-date small muted">' +
    fmt(addDays(state.start, day - 1)) +
    (doneOn ? ' · ' + t('plan.prevDone', { date: fmt(doneOn) }) : '') +
    '</p>' +
    letters +
    '<ol class="tasks">' +
    plan.tasks.map((x) => '<li>' + x + '</li>').join('') +
    '</ol><div class="btnrow"><button class="btn ' +
    (doneOn ? '' : 'primary') +
    '" id="dayToggle">' +
    (doneOn ? t('plan.markNotDone') : t('plan.markDone', { d: day })) +
    '</button></div></div>'
  );
}
/** The same day as a card over the page. @param {number} day */
function openDaySheet(day) {
  const plan = PL()[day - 1];
  if (!plan) return;
  const letters = focusKana(day);
  const root = presentSheet(
    t('plan.prevDay', { n: day, title: plan.t }),
    dayHtml(
      day,
      letters.length
        ? '<p class="dsh-letters" aria-hidden="true">' + letters.map((k) => '<span>' + k + '</span>').join('') + '</p>'
        : '',
    ),
  );
  const toggle = must('#dayToggle', root);
  toggle.onclick = () => {
    closeSheet();
    setDayComplete(day, !state.done[day]);
    renderAll();
  };
  toggle.focus({ preventScroll: true });
}
/** Start date and reset, away from the main screen. */
function openSettingsSheet() {
  const root = presentSheet(
    t('plan.settingsT'),
    '<div class="dsh"><h3 class="dsh-title">' +
      t('plan.settingsT') +
      '</h3><p class="small muted dsh-help">' +
      t('plan.how1') +
      '</p><div class="srow"><label for="startDate">' +
      t('plan.startDate') +
      '</label><input type="date" id="startDate" value="' +
      state.start +
      '"></div><p class="small muted dsh-help">' +
      t('plan.missed') +
      '</p><div class="btnrow"><button class="btn danger" id="resetBtn">' +
      t('plan.reset') +
      '</button></div></div>',
  );
  const startDate = must('#startDate', root, HTMLInputElement);
  startDate.onchange = () => {
    if (/^\d{4}-\d{2}-\d{2}$/.test(startDate.value)) {
      setStartDate(startDate.value);
      renderAll();
    }
  };
  const reset = must('#resetBtn', root);
  let armed = false;
  reset.onclick = () => {
    if (!armed) {
      armed = true;
      reset.classList.add('armed');
      reset.textContent = t('plan.resetConfirm', { name: (me() || { name: '' }).name });
      setTimeout(() => {
        if (!reset.isConnected) return;
        armed = false;
        reset.classList.remove('armed');
        reset.textContent = t('plan.reset');
      }, 4000);
      return;
    }
    closeSheet();
    resetProgress();
    renderAll();
  };
}
/** A tappable row of an inset list: label, optional value, chevron. @param {string} id @param {string} label @param {string} [value] */
const listRow = (id, label, value) =>
  '<li><button class="irow" id="' +
  id +
  '"><span class="il">' +
  label +
  '</span>' +
  (value ? '<span class="iv">' + value + '</span>' : '') +
  CHEVRON +
  '</button></li>';
function doneCount() {
  const total = PLEN();
  return Object.keys(state.done).filter((d) => Number(d) >= 1 && Number(d) <= total).length;
}
export function renderPlan() {
  const n = dayNumber(),
    day = curDay(),
    d = PL()[day - 1],
    L = PLEN();
  const focus = focusKana(day);
  let h = '';
  if (n < 1)
    h +=
      '<h2>' +
      t('plan.starts', { date: fmt(state.start) }) +
      '</h2><p class="date">' +
      t('plan.todayIs', { date: fmt(todayISO(), true) }) +
      '</p>';
  else if (n > L)
    h +=
      '<h2>' +
      t('plan.complete') +
      '</h2><p class="date">' +
      fmt(todayISO(), true) +
      '</p><p>' +
      t('plan.keep') +
      '</p><div class="btnrow"><button class="btn primary bigbtn" id="goWeak">' +
      t('plan.drillWeak') +
      '</button></div>';
  else {
    const steps = lessonSteps(),
      next = steps.find((x) => !x.done);
    h +=
      '<p class="eyebrowless date">' +
      fmt(todayISO(), true) +
      '</p><h2>' +
      t('plan.dayOf', { n, total: L }) +
      '</h2><p class="dtitle">' +
      d.t +
      '</p>';
    h +=
      '<div class="cols"><div class="lesson"><ol class="steps">' +
      steps
        .map((x, i) => {
          const st = x.done ? 'done' : x === next ? 'now' : 'next';
          return (
            '<li class="' +
            st +
            '"><span class="snum" aria-hidden="true">' +
            (x.done ? CHECK : i + 1) +
            '</span><button class="sbody" data-step="' +
            x.id +
            '"><b>' +
            t(`step.${x.id}`) +
            '</b><span class="small muted">' +
            (x.id === 'quiz'
              ? x.score !== undefined && x.score >= 0
                ? t('step.quizScore', { p: x.score })
                : t('step.quizD')
              : x.m > 1
                ? t('rm.of', { v: x.n, m: x.m })
                : t(`step.${x.id}D`)) +
            '</span></button></li>'
          );
        })
        .join('') +
      '</ol>';
    h += !next
      ? '<p class="lessondone">' +
        t('lesson.done') +
        '</p><div class="btnrow"><button class="btn bigbtn" id="goMore">' +
        t('lesson.more') +
        '</button></div>'
      : '<div class="btnrow"><button class="btn primary bigbtn" id="goNext">' +
        (steps.indexOf(next) === 0 && next.n === 0
          ? t('lesson.start')
          : t('lesson.continue', { step: t(`step.${next.id}`) })) +
        '</button></div>';
    h += '</div><div class="col">';
    if (focus.length)
      h += '<h3>' + t('plan.letters') + '</h3>' + kanaSquares(focus, focus.length > 12);
  }
  /* the rest is one tap away: each row opens a card or a page, nothing expands in place */
  h +=
    '<ul class="ilist">' +
    listRow('openDay', t('plan.tasksT')) +
    (isSpread() ? '' : listRow('openDays', t('plan.allDays', { total: L }), '<bdi>' + doneCount() + ' / ' + L + '</bdi>')) +
    listRow('openSettings', t('plan.settingsT')) +
    '</ul>' +
    (n >= 1 && n <= L ? '</div></div>' : '');
  h += '<footer class="credit"><p>' + t('credits') + '</p>' + byline() + '</footer>';
  const root = must('#tab-plan');
  if (isSpread()) {
    const shown = chosen && chosen <= L ? chosen : day,
      old = $('.toclist', root),
      at = old ? old.scrollTop : 0,
      letters = focusKana(shown);
    root.innerHTML =
      '<div class="book">' +
      curriculum(day, shown) +
      '<section class="leaf">' +
      (shown === day ? h : dayHtml(shown, letters.length ? kanaSquares(letters, letters.length > 12) : '')) +
      '</section></div>';
    bindCurriculum(root, day, shown);
    const now = $('[aria-current]', root);
    const list = must('.toclist', root);
    list.scrollTop = at;
    if (arriving && now)
      requestAnimationFrame(() => {
        if (!list.isConnected) return;
        arriving = false;
        list.scrollTop = Math.max(0, now.offsetTop - 64);
      });
    if (shown !== day) return;
  } else {
    enterPlan();
    root.innerHTML = h;
  }
  const gn = $('#goNext', root);
  if (gn)
    gn.onclick = () => {
      const step = lessonSteps().find((x) => !x.done);
      if (step) runStep(step.id);
    };
  $$('[data-step]', root).forEach(
    (b) =>
      (b.onclick = () => {
        if (isLessonStep(b.dataset.step)) runStep(b.dataset.step);
      }),
  );
  const gw = $('#goWeak', root);
  if (gw)
    gw.onclick = () => {
      ui.drillSel = new Set(['weak']);
      ui.session = null;
      showTab('drill');
    };
  const gm = $('#goMore', root);
  if (gm)
    gm.onclick = () => {
      ui.drillSel = new Set(['sofar']);
      ui.session = null;
      showTab('drill');
    };
  must('#openDay', root).onclick = () => openDaySheet(day);
  const od = $('#openDays', root);
  if (od) od.onclick = () => showTab('days');
  must('#openSettings', root).onclick = openSettingsSheet;
}
/** One day in a list of days. @param {number} dn @param {string} attrs */
function dayRow(dn, attrs) {
  const p = PL()[dn - 1],
    n = dayNumber(),
    done = state.done[dn],
    status = done ? 'done' : dn === n ? 'now' : dn < n ? 'open' : 'up';
  return (
    '<li><button class="irow drow ' +
    status +
    '" ' +
    attrs +
    '><span class="ldot" aria-hidden="true">' +
    (done ? CHECK : dn) +
    '</span><span class="lt"><b>' +
    p.t +
    '</b><span class="small muted">' +
    fmt(addDays(state.start, dn - 1)) +
    (done ? t('plan.doneSuffix') : '') +
    '</span></span><span class="kp" aria-hidden="true">' +
    focusKana(dn).slice(0, 5).join('') +
    '</span>' +
    CHEVRON +
    '</button></li>'
  );
}
const daysTitle = () => '<h2>' + t('plan.allDays', { total: PLEN() }) + '</h2><p class="small muted">' + t('pg.lessonsBig', { v: doneCount(), m: PLEN() }) + '</p>';
/** The whole plan as one list; a tap opens that day's card. */
export function renderDays() {
  const root = must('#tab-days');
  root.innerHTML =
    daysTitle() + '<ol class="ilist days">' + PL().map((_, i) => dayRow(i + 1, 'data-day="' + (i + 1) + '"')).join('') + '</ol>';
  $$('[data-day]', root).forEach((b) => (b.onclick = () => openDaySheet(Number(b.dataset.day))));
}

/* ---------- the open book (iPhone Duo open and sideways, js/ui/spread.js) ---------- */
/** The day chosen on the curriculum page; null is today's lesson. @type {number | null} */
let chosen = null;
/** true until the curriculum has moved to today's row after the page was opened */
let arriving = true;
/** Opening Today always shows today's lesson. */
export function enterPlan() {
  chosen = null;
  arriving = true;
}
/** The curriculum: every day of the plan, on the first page. @param {number} today @param {number} shown */
const curriculum = (today, shown) =>
  '<section class="toc" aria-label="' +
  t('plan.allDays', { total: PLEN() }) +
  '">' +
  daysTitle() +
  '<ol class="ilist toclist">' +
  PL()
    .map((_, i) => dayRow(i + 1, 'data-toc="' + (i + 1) + '"' + (i + 1 === shown ? ' aria-current="true"' : '')))
    .join('') +
  '</ol></section>';
/** @param {HTMLElement} root @param {number} today @param {number} shown */
function bindCurriculum(root, today, shown) {
  $$('[data-toc]', root).forEach(
    (b) =>
      (b.onclick = () => {
        const day = Number(b.dataset.toc);
        if (day === shown) return;
        chosen = day === today ? null : day;
        renderPlan();
        must('[data-toc="' + day + '"]', root).focus({ preventScroll: true });
        replay($('.leaf', root), 'turn');
      }),
  );
  const toggle = $('#dayToggle', root);
  if (toggle)
    toggle.onclick = () => {
      setDayComplete(shown, !state.done[shown]);
      renderAll();
      must('#dayToggle', root).focus({ preventScroll: true });
    };
}
