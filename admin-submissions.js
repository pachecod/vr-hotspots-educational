var escapeHtml = (typeof window !== 'undefined' && typeof window.escapeHtml === 'function')
  ? window.escapeHtml
  : function (str) {
      return String(str == null ? '' : str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    };


function isLegacyVersion(versionId) {
  return String(versionId || '').startsWith('legacy:');
}

function legacyFileName(versionId, fileName) {
  return fileName || String(versionId).replace(/^legacy:/, '');
}

function formatHostedLinks(sub) {
  if (!sub || (!sub.isHosted && !sub.hostedUrl && !sub.tourUrl && !sub.hostedPath)) return '';
  const path =
    sub.hostedPath ||
    (typeof sub.hostedUrl === 'string' && sub.hostedUrl.match(/^\/hosted\/([^/]+)/)?.[1]) ||
    (typeof sub.tourUrl === 'string' && sub.tourUrl.match(/^\/hosted\/([^/]+)/)?.[1]) ||
    '';
  const tourUrl = sub.tourUrl || sub.hostedUrl || (path ? `/hosted/${path}/index.html` : '');
  const flatUrl =
    sub.flatPageUrl || (path ? `/hosted/${path}/flat-pages/main/index.html` : '');
  let html = '';
  if (path) {
    html += `<br><strong>Hosted name:</strong> <code>${escapeHtml(path)}</code>`;
  }
  if (tourUrl) {
    html += `<br><strong>360° tour:</strong> <a href="${escapeHtml(tourUrl)}" target="_blank" rel="noopener">${escapeHtml(tourUrl)}</a>`;
  }
  if (flatUrl) {
    html += `<br><strong>Flat page:</strong> <a href="${escapeHtml(flatUrl)}" target="_blank" rel="noopener">${escapeHtml(flatUrl)}</a>`;
  }
  return html;
}

function formatSubmittedBy(sub) {
  return sub.studentUsername || sub.studentName || sub.studentDisplayName || 'Unknown';
}

/** Host URL slug: keep date slashes as dashes (8/6 → 8-6), not stripped to 86. */
function suggestHostPath(projectName, studentName, { repaired = false } = {}) {
  const slugPart = (value, { keepEmpty = false } = {}) => {
    const s = String(value || '')
      .trim()
      .replace(/\//g, '-')
      .replace(/\s+/g, '-')
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '')
      .toLowerCase();
    return s || (keepEmpty ? '' : '');
  };
  const projectPart = slugPart(projectName) || 'project';
  const studentPart = slugPart(studentName, { keepEmpty: true });
  let path = studentPart ? `${projectPart}_${studentPart}` : projectPart;
  if (repaired) path += '_repaired';
  return path.replace(/_+/g, '_');
}

function isSubmissionHosted(sub) {
  return !!(sub.isHosted || sub.hostedUrl || sub.tourUrl || sub.hostedPath);
}

function showHostSuccess(result) {
  let banner = document.getElementById('host-result');
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'host-result';
    banner.className = 'host-result';
    const main = document.getElementById('main-content');
    const anchor = main?.querySelector('h1');
    if (anchor && anchor.nextSibling) {
      main.insertBefore(banner, anchor.nextSibling);
    } else if (main) {
      main.prepend(banner);
    }
  }
  const tourUrl = result.tourUrl || result.hostedUrl;
  let html = '<strong>Hosted successfully</strong><br>';
  if (tourUrl) {
    html += `360° tour: <a href="${escapeHtml(tourUrl)}" target="_blank" rel="noopener">${escapeHtml(tourUrl)}</a><br>`;
  }
  if (result.flatPageUrl) {
    html += `Flat page: <a href="${escapeHtml(result.flatPageUrl)}" target="_blank" rel="noopener">${escapeHtml(result.flatPageUrl)}</a>`;
  }
  banner.innerHTML = html;
  banner.style.display = 'block';
}

const HOST_PROGRESS_STAGES = [
  { percent: 8, label: 'Downloading project from storage…' },
  { percent: 22, label: 'Extracting project files…' },
  { percent: 45, label: 'Uploading files to cloud storage…' },
  { percent: 68, label: 'Uploading media and assets…' },
  { percent: 82, label: 'Almost done — finishing upload…' },
];

let hostProgressTimer = null;
let hostProgressStageIndex = 0;
let hostProgressValue = 0;

/**
 * Hosting runs on the server as a background job; follow its real progress until it finishes.
 * Resolves to { success, ...result } or { success: false, message }.
 */
async function waitForHostJob(jobId) {
  const deadline = Date.now() + 20 * 60 * 1000;
  let misses = 0;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    let data;
    try {
      const res = await adminFetch(`/admin/host-jobs/${encodeURIComponent(jobId)}`);
      data = await res.json();
      if (res.status === 404) return { success: false, message: data.message || 'Hosting job not found.' };
    } catch (err) {
      // A brief blip (or the server restarting) — keep trying for a little while.
      if (++misses >= 10) return { success: false, message: 'Lost contact with the server while hosting. Please try again.' };
      continue;
    }
    misses = 0;
    const job = data && data.job;
    if (!job) continue;
    if (hostProgressTimer) {
      clearInterval(hostProgressTimer);
      hostProgressTimer = null;
    }
    if (job.status === 'done') return { success: true, ...(job.result || {}) };
    if (job.status === 'error') return { success: false, message: `Hosting failed: ${job.error}` };
    setHostProgressUi(Math.max(2, Math.min(99, job.percent || 0)), job.step || 'Working…');
  }
  return { success: false, message: 'Hosting is taking unusually long. Check Hosted Pages in a few minutes.' };
}

function setHostProgressUi(percent, statusText) {
  const bar = document.getElementById('host-progress-bar');
  const status = document.getElementById('host-progress-status');
  if (bar) bar.style.width = `${Math.min(100, Math.max(0, percent))}%`;
  if (status && statusText) status.textContent = statusText;
}

function setSubmissionActionsDisabled(disabled) {
  document.querySelectorAll('.submission-card .actions button').forEach((el) => {
    el.disabled = disabled;
  });
}

function startHostProgress(projectName, urlPath) {
  const overlay = document.getElementById('host-progress-overlay');
  const title = document.getElementById('host-progress-title');
  if (title) {
    const name = String(projectName || 'Project').trim();
    const path = String(urlPath || '').trim();
    title.textContent = path ? `Hosting ${name} at /${path}` : `Hosting ${name}`;
  }
  hostProgressStageIndex = 0;
  hostProgressValue = 0;
  setHostProgressUi(0, HOST_PROGRESS_STAGES[0].label);
  if (overlay) {
    overlay.hidden = false;
    overlay.setAttribute('aria-busy', 'true');
  }
  setSubmissionActionsDisabled(true);

  if (hostProgressTimer) clearInterval(hostProgressTimer);
  hostProgressTimer = setInterval(() => {
    const stage = HOST_PROGRESS_STAGES[hostProgressStageIndex];
    const nextStage = HOST_PROGRESS_STAGES[hostProgressStageIndex + 1];
    const target = nextStage ? nextStage.percent : 88;
    if (hostProgressValue < target) {
      hostProgressValue = Math.min(target, hostProgressValue + 1.5);
      setHostProgressUi(hostProgressValue, stage.label);
      return;
    }
    if (nextStage) {
      hostProgressStageIndex += 1;
      setHostProgressUi(hostProgressValue, nextStage.label);
    }
  }, 700);
}

async function finishHostProgress(success) {
  if (hostProgressTimer) {
    clearInterval(hostProgressTimer);
    hostProgressTimer = null;
  }
  if (success) {
    setHostProgressUi(100, 'Hosting complete.');
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
  stopHostProgress();
}

function stopHostProgress() {
  if (hostProgressTimer) {
    clearInterval(hostProgressTimer);
    hostProgressTimer = null;
  }
  const overlay = document.getElementById('host-progress-overlay');
  if (overlay) {
    overlay.hidden = true;
    overlay.setAttribute('aria-busy', 'false');
  }
  setHostProgressUi(0, 'Starting…');
  setSubmissionActionsDisabled(false);
}

function kindBadge(kind) {
  const labels = {
    submitted: 'Submitted',
    admin_return: 'Teacher feedback',
    admin_assigned: 'Assigned project',
    admin_repair: 'Repaired copy',
    draft: 'Draft',
  };
  const cls =
    kind === 'admin_return' || kind === 'admin_assigned' || kind === 'admin_repair'
      ? 'badge-return'
      : kind === 'draft'
      ? 'badge-draft'
      : 'badge-submitted';
  return `<span class="badge ${cls}">${labels[kind] || kind}</span>`;
}

async function loadClassesAndStudents() {
  try {
    const res = await adminFetch('/api/classes');
    const classes = await res.json();
    const classSel = document.getElementById('filter-class');
    const studentSel = document.getElementById('filter-student');
    if (!classSel) return;

    classes.forEach((c) => {
      const opt = document.createElement('option');
      opt.value = c.id;
      opt.textContent = c.name;
      classSel.appendChild(opt);
    });

    classSel.addEventListener('change', async () => {
      studentSel.innerHTML = '<option value="">All team members or students</option>';
      const classId = classSel.value;
      if (!classId) return;
      const sRes = await adminFetch(`/api/classes/${classId}/students`);
      const students = await sRes.json();
      students.forEach((s) => {
        const opt = document.createElement('option');
        opt.value = s.id;
        opt.textContent = s.displayName || s.display_name;
        studentSel.appendChild(opt);
      });
    });
  } catch (err) {
    console.warn('Could not load class filters:', err);
  }
}

function revealDangerZone() {
  const dangerZone = document.getElementById('danger-zone');
  if (dangerZone) dangerZone.hidden = false;
}

async function loadInbox() {
  const container = document.getElementById('inbox-list');
  try {
    const classId = document.getElementById('filter-class')?.value || '';
    const studentId = document.getElementById('filter-student')?.value || '';
    const filter = document.getElementById('filter-notes')?.value || 'all';
    const hostedFilter = document.getElementById('filter-hosted')?.value || 'all';
    const featuredFilter = document.getElementById('filter-featured')?.value || 'all';
    const params = new URLSearchParams();
    if (classId) params.set('classId', classId);
    if (studentId) params.set('studentId', studentId);
    if (filter && filter !== 'all') params.set('filter', filter);
    if (hostedFilter && hostedFilter !== 'all') params.set('hostedFilter', hostedFilter);
    if (featuredFilter && featuredFilter !== 'all') params.set('featuredFilter', featuredFilter);
    params.set('_', String(Date.now()));
    const url = '/admin/submissions-inbox' + (params.toString() ? '?' + params.toString() : '');
    const response = await adminFetch(url, { cache: 'no-store' });
    const submissions = await response.json();

    if (!submissions.length) {
      const hasFilters =
        document.getElementById('filter-class')?.value ||
        document.getElementById('filter-student')?.value ||
        (document.getElementById('filter-notes')?.value || 'all') !== 'all' ||
        (document.getElementById('filter-hosted')?.value || 'all') !== 'all' ||
        (document.getElementById('filter-featured')?.value || 'all') !== 'all';
      container.innerHTML = hasFilters
        ? '<p>No submissions match the current filters.</p>'
        : '<p>No submissions yet.</p>';
      revealDangerZone();
      return;
    }

    // After Save and Send, the editor returns with ?updated=<threadId>: pin that project first.
    const updatedThreadId = new URLSearchParams(window.location.search).get('updated');
    if (updatedThreadId) {
      const idx = submissions.findIndex((s) => s.threadId === updatedThreadId);
      if (idx > 0) submissions.unshift(submissions.splice(idx, 1)[0]);
    }

    container.innerHTML = submissions
      .map((sub) => {
        const versionId = sub.id;
        const threadId = sub.threadId;
        const noteBlock = sub.studentNote
          ? `<div class="note-block"><strong>Team member or student note:</strong>${escapeHtml(sub.studentNote)}</div>`
          : sub.kind === 'admin_return' && sub.adminNote
          ? `<div class="note-block"><strong>Admin note:</strong>${escapeHtml(sub.adminNote)}</div>`
          : '';
        const hostedLink = formatHostedLinks(sub);
        const hosted = isSubmissionHosted(sub);
        const featured = !!sub.featuredOnHostedGallery;

        const legacy = isLegacyVersion(versionId);
        const studentLabel = formatSubmittedBy(sub);
        const historyBtn = legacy
          ? ''
          : `<button class="btn-history" type="button" data-action="toggle-history">📜 Version history</button>`;
        // Only offer repaired copies when "Repair media" has produced at least one.
        const repairsBtn =
          legacy || !sub.repairCount
            ? ''
            : `<button class="btn-repairs" type="button" data-action="toggle-repairs">Repaired versions (${sub.repairCount})</button>`;
        const reviewLink = legacy
          ? ''
          : `<a class="btn btn-review" href="/index.html?adminReview=1&versionId=${encodeURIComponent(versionId)}">✏️ Review in Editor</a>`;

        return `
          <div class="submission-card" data-version-id="${escapeHtml(versionId)}" data-thread-id="${escapeHtml(threadId)}" data-project-name="${escapeHtml(sub.projectName || '')}" data-student-name="${escapeHtml(studentLabel)}" data-student-id="${escapeHtml(sub.studentId || '')}" data-class-id="${escapeHtml(sub.classId || '')}" data-file-name="${escapeHtml(sub.fileName || '')}">
            <h3>${escapeHtml(sub.projectName)} ${kindBadge(sub.kind === 'admin_return' ? 'admin_return' : 'submitted')}${featured ? ' <span class="badge badge-featured">Featured</span>' : ''}${legacy ? ' <span class="badge badge-draft">B2 only</span>' : ''}</h3>
            <p class="submitted-by">Submitted by: <strong>${escapeHtml(studentLabel)}</strong>${sub.className ? ` <span class="submitted-by-class">(${escapeHtml(sub.className)})</span>` : ''}</p>
            <div class="meta">
              <strong>Version:</strong> #${sub.versionNumber || 1}<br>
              <strong>Submitted:</strong> ${sub.submittedAt || sub.createdAt ? new Date(sub.submittedAt || sub.createdAt).toLocaleString() : '—'}<br>
              <strong>File:</strong> ${escapeHtml(sub.fileName)}${hostedLink}
              ${sub.studentId ? `<br><a href="admin-common-assets.html?view=content&studentId=${encodeURIComponent(sub.studentId)}">View in Content Hub</a>` : ''}
            </div>
            ${noteBlock}
            <div class="actions">
              <button class="btn-download" type="button" data-action="download">📥 Download</button>
              ${
                legacy
                  ? ''
                  : `<button class="btn-repair" type="button" data-action="repair-media">🔧 Repair media</button>`
              }
              ${repairsBtn}
              ${
                hosted
                  ? `<button class="btn-unhost" type="button" data-action="unhost">🚫 Unhost</button>`
                  : `<button class="btn-host" type="button" data-action="host">🌐 Host</button>`
              }
              ${
                hosted
                  ? featured
                    ? `<button class="btn-unfeature" type="button" data-action="unfeature">Remove from Hosted List</button>`
                    : `<button class="btn-feature" type="button" data-action="feature">Feature on Hosted List</button>`
                  : ''
              }
              ${reviewLink}
              ${historyBtn}
              <button class="btn-delete" type="button" data-action="delete">🗑️ Delete</button>
            </div>
            <div class="version-history" id="history-${escapeHtml(threadId)}"></div>
            <div class="version-history repairs-panel" data-repairs-panel></div>
          </div>`;
      })
      .join('');
    bindInboxCardActions(container);
    if (updatedThreadId) {
      const card = container.querySelector(`.submission-card[data-thread-id="${CSS.escape(updatedThreadId)}"]`);
      if (card) {
        card.classList.add('recently-updated');
        card.scrollIntoView({ block: 'nearest' });
      }
      // Pin only on the first load after returning from the editor.
      const cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete('updated');
      history.replaceState(null, '', cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);
    }
    revealDangerZone();
  } catch (error) {
    if (error.code === 'AUTH_REQUIRED') {
      const main = document.getElementById('main-content');
      if (main) main.style.display = 'none';
      const dangerZone = document.getElementById('danger-zone');
      if (dangerZone) dangerZone.hidden = true;
      requireAdminSession('login-root', initInbox);
      return;
    }
    container.innerHTML = '<p style="color:#dc3545;">Error loading inbox.</p>';
    revealDangerZone();
  }
}

function bindInboxCardActions(container) {
  if (!container || container.dataset.repairsBound === '1') return;
  container.dataset.repairsBound = '1';
  container.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn || !container.contains(btn)) return;
    const action = btn.getAttribute('data-action');
    if (!action) return;

    const card = btn.closest('.submission-card');
    const repairCard = btn.closest('.repair-card');

    try {
      if (action === 'toggle-repairs') {
        e.preventDefault();
        if (!card) return;
        await toggleRepairs(
          card.getAttribute('data-thread-id') || '',
          btn,
          card.getAttribute('data-project-name') || 'project',
          card.getAttribute('data-student-name') || '',
          card.getAttribute('data-student-id') || '',
          card.getAttribute('data-class-id') || '',
          card.getAttribute('data-version-id') || ''
        );
        return;
      }

      if (action === 'toggle-history') {
        e.preventDefault();
        if (!card) return;
        await toggleHistory(card.getAttribute('data-thread-id') || '', btn);
        return;
      }

      if (action === 'download') {
        e.preventDefault();
        if (!card) return;
        await downloadVersion(
          card.getAttribute('data-version-id') || '',
          card.getAttribute('data-file-name') || 'project.zip'
        );
        return;
      }

      if (action === 'repair-media' || action === 'repair-media-version') {
        e.preventDefault();
        const versionId =
          btn.getAttribute('data-version-id') || (card && card.getAttribute('data-version-id')) || '';
        const projectName =
          btn.getAttribute('data-project-name') ||
          (card && card.getAttribute('data-project-name')) ||
          'project';
        const studentName =
          btn.getAttribute('data-student-name') ||
          (card && card.getAttribute('data-student-name')) ||
          '';
        const threadId =
          btn.getAttribute('data-thread-id') || (card && card.getAttribute('data-thread-id')) || '';
        const studentId =
          btn.getAttribute('data-student-id') || (card && card.getAttribute('data-student-id')) || '';
        const classId =
          btn.getAttribute('data-class-id') || (card && card.getAttribute('data-class-id')) || '';
        if (!versionId && !card) return;
        await repairMediaVersion(versionId, projectName, studentName, threadId, studentId, classId);
        return;
      }

      if (action === 'host') {
        e.preventDefault();
        if (!card) return;
        await hostVersion(
          card.getAttribute('data-version-id') || '',
          card.getAttribute('data-project-name') || 'project'
        );
        return;
      }

      if (action === 'unhost') {
        e.preventDefault();
        if (!card) return;
        await unhostVersion(
          card.getAttribute('data-version-id') || '',
          card.getAttribute('data-file-name') || '',
          card.getAttribute('data-project-name') || 'project'
        );
        return;
      }

      if (action === 'feature' || action === 'unfeature') {
        e.preventDefault();
        if (!card) return;
        await setHostedGalleryFeature(
          card.getAttribute('data-version-id') || '',
          card.getAttribute('data-file-name') || '',
          action === 'feature'
        );
        return;
      }

      if (action === 'delete') {
        e.preventDefault();
        if (!card) return;
        await deleteVersion(
          card.getAttribute('data-version-id') || '',
          card.getAttribute('data-project-name') || ''
        );
        return;
      }

      if (action === 'repair-download') {
        e.preventDefault();
        await downloadVersion(
          btn.getAttribute('data-version-id') || '',
          btn.getAttribute('data-file-name') || 'repaired.zip'
        );
        return;
      }

      if (action === 'repair-host') {
        e.preventDefault();
        if (!card) return;
        const hostHint = btn.getAttribute('data-host-hint') || 'project_repaired';
        const hostedPath = btn.getAttribute('data-hosted-path') || hostHint;
        await hostVersion(btn.getAttribute('data-version-id') || '', hostHint, {
          suggestedPath: hostedPath,
          repaired: true,
          threadId: card.getAttribute('data-thread-id') || '',
          projectName: card.getAttribute('data-project-name') || 'project',
          studentName: card.getAttribute('data-student-name') || '',
          studentId: card.getAttribute('data-student-id') || '',
          classId: card.getAttribute('data-class-id') || '',
          parentVersionId: card.getAttribute('data-version-id') || '',
        });
        return;
      }

      if (action === 'repair-assign') {
        e.preventDefault();
        e.stopPropagation();
        if (!card) return;
        openAssignFromRepair(
          btn.getAttribute('data-hosted-path') || '',
          card.getAttribute('data-student-id') || '',
          card.getAttribute('data-class-id') || '',
          card.getAttribute('data-project-name') || 'project',
          card.getAttribute('data-student-name') || '',
          btn.getAttribute('data-repair-id') || (repairCard && repairCard.getAttribute('data-repair-id')) || ''
        );
      }
    } catch (err) {
      console.error('Inbox action failed', action, err);
      alert('Action failed: ' + (err.message || err));
    }
  });
}

async function downloadVersion(versionId, fileName) {
  try {
    const downloadUrl = isLegacyVersion(versionId)
      ? `/admin/download/${encodeURIComponent(legacyFileName(versionId, fileName))}`
      : `/admin/versions/${versionId}/download`;
    const response = await adminFetch(downloadUrl);
    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      throw new Error(err.message || 'Download failed');
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    link.click();
    URL.revokeObjectURL(url);
  } catch (err) {
    alert('Download failed: ' + err.message);
  }
}

function formatRenameList(renames) {
  if (!Array.isArray(renames) || !renames.length) return '';
  return renames
    .map((r) => {
      const from = String(r.from || '').split('/').pop();
      const to = String(r.to || '').split('/').pop();
      return `• ${from} → ${to}`;
    })
    .join('\n');
}

function resolveVersionHostedPath(v) {
  if (!v) return '';
  if (v.hostedPath) return String(v.hostedPath).trim();
  const fromUrl = String(v.tourUrl || v.hostedUrl || '');
  const m = fromUrl.match(/\/hosted\/([^/]+)/i);
  return m ? m[1] : '';
}

function renderRepairRows(repairs, ctx) {
  if (!repairs.length) {
    return '<p class="repairs-empty">No repaired copies yet. Use <strong>Repair media</strong> on this submission first.</p>';
  }
  return repairs
    .map((v) => {
      const hostHint = suggestHostPath(ctx.projectName, ctx.studentName, { repaired: true });
      const hostedName = resolveVersionHostedPath(v);
      const note = v.adminNote ? `<div class="repair-note"><em>${escapeHtml(v.adminNote)}</em></div>` : '';
      const links = formatHostedLinks({ ...v, hostedPath: hostedName || v.hostedPath });
      return `<div class="repair-card" data-repair-id="${escapeHtml(v.id)}">
        <div class="repair-card-head">
          ${kindBadge('admin_repair')} <strong>v${v.versionNumber}</strong>
          <span class="repair-parent">from submitted v${escapeHtml(String(ctx.parentVersionNumber || ''))} · ${escapeHtml(ctx.projectName || '')}</span>
        </div>
        <div class="meta">
          <strong>File:</strong> ${escapeHtml(v.fileName || '—')}<br>
          <strong>Created:</strong> ${v.createdAt ? new Date(v.createdAt).toLocaleString() : '—'}
          ${
            hostedName
              ? `<br><strong>Hosted as:</strong> <code>${escapeHtml(hostedName)}</code>`
              : '<br><em>Not hosted yet — host to preview the fix</em>'
          }
          ${links}
        </div>
        ${note}
        <div class="actions repair-actions">
          <button class="btn-download" type="button" data-action="repair-download" data-version-id="${escapeHtml(v.id)}" data-file-name="${escapeHtml(v.fileName || 'repaired.zip')}">Download</button>
          <button class="btn-host" type="button" data-action="repair-host" data-version-id="${escapeHtml(v.id)}" data-host-hint="${escapeHtml(hostHint)}" data-hosted-path="${escapeHtml(hostedName || hostHint)}">Host</button>
          <a class="btn btn-review" href="/index.html?adminReview=1&versionId=${encodeURIComponent(v.id)}">Review</a>
          <button class="btn-assign-repair" type="button" data-action="repair-assign" data-hosted-path="${escapeHtml(hostedName)}" data-repair-id="${escapeHtml(v.id)}">Assign / send to student</button>
        </div>
      </div>`;
    })
    .join('');
}

async function fetchThreadRepairs(threadId) {
  const res = await adminFetch(`/admin/projects/${encodeURIComponent(threadId)}/versions`);
  const data = await res.json();
  if (!data.success) throw new Error(data.message || 'Could not load versions');
  return (data.versions || []).filter((v) => v.kind === 'admin_repair');
}

async function toggleRepairs(
  threadId,
  btn,
  projectName,
  studentName,
  studentId,
  classId,
  parentVersionId,
  options = {}
) {
  const card =
    (btn && btn.closest && btn.closest('.submission-card')) ||
    document.querySelector(`.submission-card[data-thread-id="${CSS.escape(threadId)}"]`);
  const panel = card?.querySelector('[data-repairs-panel]');
  if (!panel) {
    console.warn('Repairs panel not found for thread', threadId);
    alert('Could not find the repaired-versions panel for this submission.');
    return;
  }
  const forceOpen = !!options.forceOpen;
  if (panel.classList.contains('open') && !forceOpen) {
    panel.classList.remove('open');
    if (btn) btn.classList.remove('active');
    return;
  }
  panel.innerHTML = 'Loading repaired versions…';
  panel.classList.add('open');
  if (btn) btn.classList.add('active');
  try {
    if (!threadId) throw new Error('Missing thread id');
    const repairs = await fetchThreadRepairs(threadId);
    const parentVersionNumber =
      card?.querySelector('.meta')?.textContent?.match(/Version:\s*#?(\d+)/)?.[1] || '';
    panel.innerHTML =
      `<div class="repairs-heading">Repaired copies of this submission</div>` +
      renderRepairRows(repairs, {
        threadId,
        projectName:
          projectName || card?.getAttribute('data-project-name') || 'project',
        studentName: studentName || card?.getAttribute('data-student-name') || '',
        studentId: studentId || card?.getAttribute('data-student-id') || '',
        classId: classId || card?.getAttribute('data-class-id') || '',
        parentVersionId:
          parentVersionId || card?.getAttribute('data-version-id') || '',
        parentVersionNumber,
      });
    if (btn) {
      btn.textContent = `Repaired versions (${repairs.length})`;
      if (!repairs.length) btn.remove();
    }
  } catch (err) {
    console.error(err);
    panel.innerHTML = `<p style="color:#dc3545;">Could not load repairs: ${escapeHtml(err.message)}</p>`;
  }
}

function openAssignFromRepair(
  hostedPath,
  studentId,
  classId,
  projectName,
  studentName,
  repairVersionId
) {
  const path = String(hostedPath || '').trim();
  if (!path) {
    alert(
      'Host the repaired copy first, then use Assign / send to student. That opens Assign Project with the hosted repair preselected.'
    );
    return;
  }
  const adminNote =
    'Media filenames repaired so pictures display correctly. Please open this version and confirm your image hotspots look right.';
  const prefill = {
    source: 'hosted',
    hostedPath: path,
    projectName: projectName || 'project',
    studentId: studentId || '',
    classId: classId || '',
    studentName: studentName || '',
    repairVersionId: repairVersionId || '',
    adminNote,
  };
  try {
    sessionStorage.setItem('webxrideAssignPrefill', JSON.stringify(prefill));
  } catch (err) {
    console.warn('Could not stash assign prefill', err);
  }
  const qs = new URLSearchParams({
    source: 'hosted',
    hostedPath: path,
    projectName: prefill.projectName,
    prefill: '1',
  });
  if (studentId) qs.set('studentId', studentId);
  if (classId) qs.set('classId', classId);
  if (studentName) qs.set('studentName', studentName);
  if (repairVersionId) qs.set('repairVersionId', repairVersionId);
  qs.set('adminNote', adminNote);
  const url = `/admin-assign-project.html?${qs.toString()}`;
  console.log('[Assign repair]', url, prefill);
  window.location.href = url;
}

async function repairMediaVersion(
  versionId,
  projectName,
  studentName,
  threadId,
  studentId,
  classId
) {
  if (isLegacyVersion(versionId)) {
    alert('Media repair is not available for legacy B2-only submissions.');
    return;
  }
  const confirmed = confirm(
    `Scan "${projectName || 'this project'}" for image/video files missing extensions and save a repaired copy?\n\nThe original submission is not changed. The copy stays hidden from the student until you assign/send it.`
  );
  if (!confirmed) return;

  try {
    const response = await adminFetch(`/admin/versions/${versionId}/repair-media`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.success === false) {
      throw new Error(result.message || 'Repair failed');
    }

    if (!result.repaired) {
      alert(result.message || 'No extensionless media found to rename.');
      return;
    }

    const repairedId = result.versionId;
    const repairedName = result.fileName || 'repaired.zip';
    const hostHint = suggestHostPath(projectName, studentName, { repaired: true });
    const tid =
      threadId ||
      document.querySelector(`.submission-card[data-version-id="${versionId}"]`)?.getAttribute(
        'data-thread-id'
      ) ||
      '';

    const action = await showRepairNextStepDialog({
      message: result.message || 'Repaired copy saved.',
      renames: result.renames || [],
    });

    if (action === 'host') {
      await hostVersion(repairedId, hostHint, {
        suggestedPath: hostHint,
        repaired: true,
        threadId: tid,
        projectName,
        studentName,
        studentId,
        classId,
        parentVersionId: versionId,
      });
    } else if (action === 'download') {
      await downloadVersion(repairedId, repairedName);
      await loadInbox();
      await openRepairsPanelForThread(tid, projectName, studentName, studentId, classId, versionId);
    } else if (action === 'open' || action === null) {
      // "Show repaired versions" or dismiss → open the panel
      await loadInbox();
      await openRepairsPanelForThread(tid, projectName, studentName, studentId, classId, versionId);
    }
  } catch (err) {
    alert('Repair failed: ' + err.message);
  }
}

async function openRepairsPanelForThread(
  threadId,
  projectName,
  studentName,
  studentId,
  classId,
  parentVersionId
) {
  if (!threadId) return;
  const card = document.querySelector(
    `.submission-card[data-thread-id="${CSS.escape(threadId)}"]`
  );
  const btn = card?.querySelector('[data-action="toggle-repairs"]');
  await toggleRepairs(
    threadId,
    btn,
    projectName,
    studentName,
    studentId,
    classId,
    parentVersionId,
    { forceOpen: true }
  );
}

/** Button dialog after a successful repair (replaces typing host/open into prompt). */
function showRepairNextStepDialog({ message, renames }) {
  return new Promise((resolve) => {
    const existing = document.getElementById('repair-next-overlay');
    if (existing) existing.remove();

    const renameHtml = formatRenameList(renames)
      .split('\n')
      .filter(Boolean)
      .map((line) => `<li>${escapeHtml(line.replace(/^•\s*/, ''))}</li>`)
      .join('');

    const overlay = document.createElement('div');
    overlay.id = 'repair-next-overlay';
    overlay.className = 'repair-next-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'repair-next-title');
    overlay.innerHTML = `
      <div class="repair-next-card">
        <h2 id="repair-next-title">Repair complete</h2>
        <p class="repair-next-message">${escapeHtml(message || '')}</p>
        ${
          renameHtml
            ? `<div class="repair-next-renames"><strong>Renamed</strong><ul>${renameHtml}</ul></div>`
            : ''
        }
        <p class="repair-next-hint">Choose what to do next:</p>
        <div class="repair-next-actions">
          <button type="button" class="btn-host" data-action="host">Host for testing</button>
          <button type="button" class="btn-repairs" data-action="open">Show repaired versions</button>
          <button type="button" class="btn-download" data-action="download">Download ZIP</button>
          <button type="button" class="btn-repair-dismiss" data-action="open">Close</button>
        </div>
      </div>
    `;

    const finish = (action) => {
      overlay.remove();
      document.removeEventListener('keydown', onKey);
      resolve(action);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') finish('open');
    };
    document.addEventListener('keydown', onKey);

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) finish('open');
    });
    overlay.querySelectorAll('[data-action]').forEach((btn) => {
      btn.addEventListener('click', () => finish(btn.getAttribute('data-action')));
    });

    document.body.appendChild(overlay);
    overlay.querySelector('[data-action="host"]')?.focus();
  });
}

async function hostVersion(versionId, projectName, options = {}) {
  const suggestedPath =
    options.suggestedPath ||
    suggestHostPath(projectName, options.studentName || '', {
      repaired: !!options.repaired,
    });
  const urlPath = prompt('URL path for hosting (e.g. 8-6_student10_repaired):', suggestedPath);
  if (!urlPath || !/^[a-zA-Z0-9_-]+$/.test(urlPath)) {
    if (urlPath) alert('Invalid URL path.');
    return;
  }
  startHostProgress(projectName, urlPath);
  try {
    const hostUrl = isLegacyVersion(versionId)
      ? `/admin/host/${encodeURIComponent(legacyFileName(versionId))}`
      : `/admin/host-version/${versionId}`;
    const response = await adminFetch(hostUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ urlPath }),
    });
    let result = await response.json();
    if (result.success && result.jobId) result = await waitForHostJob(result.jobId);
    if (result.success) {
      await finishHostProgress(true);
      showHostSuccess(result);
      const tid = options.threadId;
      await loadInbox();
      await openRepairsPanelForThread(
        tid,
        options.projectName || projectName,
        options.studentName || '',
        options.studentId || '',
        options.classId || '',
        options.parentVersionId || ''
      );
    } else {
      stopHostProgress();
      alert(result.message || result.error || 'Hosting failed');
    }
  } catch (err) {
    stopHostProgress();
    alert('Hosting failed: ' + err.message);
  }
}

async function setHostedGalleryFeature(versionId, fileName, featured) {
  if (featured) {
    const confirmed = confirm(
      'Feature this project on the class Hosted List?\n\nAnyone who can open that class gallery page with the classroom password will be able to see it.'
    );
    if (!confirmed) return;
  } else {
    const confirmed = confirm('Remove this project from the class Featured Hosted List?');
    if (!confirmed) return;
  }

  try {
    const response = await adminFetch(`/admin/hosted-gallery-feature/${encodeURIComponent(versionId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ featured, fileName }),
    });
    const result = await response.json();
    if (result.success) {
      await loadInbox();
      alert(result.message || (featured ? 'Project featured.' : 'Project unfeatured.'));
    } else {
      alert(result.message || 'Could not update featured status');
    }
  } catch (err) {
    alert('Could not update featured status: ' + err.message);
  }
}

async function unhostVersion(versionId, fileName, projectName) {
  const label = String(projectName || fileName || 'this project').trim();
  const confirmed = confirm(
    `Remove public hosting for "${label}"?\n\nThe submission will stay in the queue. You can host it again later.`
  );
  if (!confirmed) return;

  try {
    const unhostUrl = isLegacyVersion(versionId)
      ? `/admin/unhost/${encodeURIComponent(legacyFileName(versionId, fileName))}`
      : `/admin/unhost-version/${versionId}`;
    const response = await adminFetch(unhostUrl, { method: 'POST' });
    const result = await response.json();
    if (result.success) {
      const banner = document.getElementById('host-result');
      if (banner) banner.style.display = 'none';
      await loadInbox();
      alert(result.message || 'Project unhosted successfully.');
    } else {
      alert(result.message || 'Unhost failed');
    }
  } catch (err) {
    alert('Unhost failed: ' + err.message);
  }
}

async function unhostEverything() {
  const confirmed = confirm(
    'This will make all public links to hosted projects inaccessible, but they will still appear in the submission queue.\n\nAre you sure?'
  );
  if (!confirmed) return;

  const btn = document.getElementById('unhost-all-btn');
  if (btn) btn.disabled = true;
  try {
    const response = await adminFetch('/admin/unhost-all', { method: 'POST' });
    const result = await response.json();
    if (result.success) {
      const banner = document.getElementById('host-result');
      if (banner) banner.style.display = 'none';
      await loadInbox();
      alert(result.message || 'All hosted projects were unhosted.');
    } else {
      alert(result.message || 'Unhost failed');
    }
  } catch (err) {
    alert('Unhost failed: ' + err.message);
  } finally {
    if (btn) btn.disabled = false;
  }
}

const DELETE_CONFIRM_PHRASE = 'I Agree';

/** Resolves true only after the admin types DELETE_CONFIRM_PHRASE and clicks Delete. */
function confirmProjectDelete(projectName) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.style.cssText =
      'position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:10000;display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;font-family:Arial,sans-serif;';
    overlay.innerHTML = `
      <div role="dialog" aria-modal="true" aria-labelledby="delete-confirm-title" style="background:#fff;color:#222;border-radius:10px;padding:24px;max-width:480px;width:100%;box-shadow:0 10px 40px rgba(0,0,0,0.3);">
        <h2 id="delete-confirm-title" style="margin:0 0 12px;font-size:20px;color:#b00020;">Delete “${escapeHtml(projectName || 'this project')}”?</h2>
        <p style="margin:0 0 8px;">This permanently removes, with no undo:</p>
        <ul style="margin:0 0 16px;padding-left:20px;line-height:1.5;">
          <li>Every version of this project (student submissions, drafts, your returned edits, repaired copies)</li>
          <li>The project from the team member's or student's cloud saves</li>
          <li>Any hosted page for it — public links and QR codes will stop working</li>
        </ul>
        <label for="delete-confirm-input" style="display:block;margin-bottom:6px;">Type <strong>${DELETE_CONFIRM_PHRASE}</strong> to confirm:</label>
        <input id="delete-confirm-input" type="text" autocomplete="off" style="width:100%;padding:10px;border:1px solid #999;border-radius:4px;box-sizing:border-box;font-size:15px;">
        <div style="margin-top:18px;display:flex;gap:8px;justify-content:flex-end;">
          <button type="button" data-delete-cancel style="padding:10px 18px;background:#666;color:#fff;border:none;border-radius:4px;cursor:pointer;">Cancel</button>
          <button type="button" data-delete-confirm disabled style="padding:10px 18px;background:#b00020;color:#fff;border:none;border-radius:4px;cursor:pointer;font-weight:bold;opacity:0.5;">Delete</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    const input = overlay.querySelector('#delete-confirm-input');
    const confirmBtn = overlay.querySelector('[data-delete-confirm]');
    const matches = () =>
      input.value.trim().replace(/\s+/g, ' ').toLowerCase() === DELETE_CONFIRM_PHRASE.toLowerCase();
    const close = (result) => {
      document.removeEventListener('keydown', onKey);
      overlay.remove();
      resolve(result);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close(false);
      if (e.key === 'Enter' && matches()) close(true);
    };
    input.addEventListener('input', () => {
      confirmBtn.disabled = !matches();
      confirmBtn.style.opacity = confirmBtn.disabled ? '0.5' : '1';
    });
    confirmBtn.addEventListener('click', () => matches() && close(true));
    overlay.querySelector('[data-delete-cancel]').addEventListener('click', () => close(false));
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) close(false);
    });
    document.addEventListener('keydown', onKey);
    input.focus();
  });
}

async function deleteVersion(versionId, projectName) {
  if (!projectName) {
    const card = document.querySelector(`.submission-card[data-version-id="${CSS.escape(versionId)}"]`);
    projectName = card?.getAttribute('data-project-name') || '';
  }
  if (!(await confirmProjectDelete(projectName))) return;
  try {
    const deleteUrl = isLegacyVersion(versionId)
      ? `/admin/delete/${encodeURIComponent(legacyFileName(versionId))}`
      : `/admin/delete-version/${versionId}`;
    const response = await adminFetch(deleteUrl, { method: 'DELETE' });
    const result = await response.json();
    if (result.success) loadInbox();
    else alert(result.message || 'Delete failed');
  } catch (err) {
    alert('Delete failed: ' + err.message);
  }
}

async function toggleHistory(threadId, btn) {
  const panel = document.getElementById('history-' + threadId);
  if (!panel) return;
  if (panel.classList.contains('open')) {
    panel.classList.remove('open');
    return;
  }
  panel.innerHTML = 'Loading...';
  panel.classList.add('open');
  try {
    const res = await adminFetch(`/admin/projects/${threadId}/versions`);
    const data = await res.json();
    const versions = data.versions || [];
    // Suggest the project's current hosted address, so hosting another version replaces the live page.
    const currentHostedPath = (versions.find((x) => x.isHosted && x.hostedPath) || {}).hostedPath || '';
    panel.innerHTML = versions
      .map((v) => {
        const note =
          v.studentNote || v.adminNote
            ? `<br><em>${escapeHtml(v.studentNote || v.adminNote)}</em>`
            : '';
        const projectLabel = v.projectName || 'project';
        const studentLabel =
          v.studentUsername || v.studentName || v.studentDisplayName || '';
        const repairHostHint = suggestHostPath(projectLabel, studentLabel, { repaired: true });
        const card = document.querySelector(`.submission-card[data-thread-id="${threadId}"]`);
        const parentId = card?.getAttribute('data-version-id') || '';
        const classId = card?.getAttribute('data-class-id') || v.classId || '';
        const studentId = card?.getAttribute('data-student-id') || v.studentId || '';
        const links = v.kind === 'admin_repair' ? formatHostedLinks(v) : '';
        const repairActions =
          v.kind === 'admin_repair'
            ? `<button type="button" class="btn-host" data-action="repair-host" data-version-id="${escapeHtml(v.id)}" data-host-hint="${escapeHtml(repairHostHint)}" data-hosted-path="${escapeHtml(resolveVersionHostedPath(v) || repairHostHint)}" style="margin-left:6px;font-size:11px;">Host</button>` +
              `<button type="button" class="btn-assign-repair" data-action="repair-assign" data-hosted-path="${escapeHtml(resolveVersionHostedPath(v))}" data-repair-id="${escapeHtml(v.id)}" style="margin-left:6px;font-size:11px;">Assign / send</button>`
            : v.kind === 'submitted' || v.kind === 'admin_return' || v.kind === 'admin_assigned'
            ? `<button type="button" data-action="repair-media-version" data-version-id="${escapeHtml(
                v.id
              )}" data-project-name="${escapeHtml(projectLabel)}" data-student-name="${escapeHtml(
                studentLabel
              )}" data-thread-id="${escapeHtml(threadId)}" data-student-id="${escapeHtml(
                studentId
              )}" data-class-id="${escapeHtml(classId)}" style="margin-left:6px;font-size:11px;">Repair media</button>`
            : '';
        const histHosted = resolveVersionHostedPath(v);
        // Any hosted version (not just the newest) can be unhosted or taken off the Hosted List here.
        const hostedControls =
          v.isHosted && histHosted
            ? `${v.kind === 'admin_repair' ? '' : formatHostedLinks(v)}
              ${v.featuredOnHostedGallery ? ' <span class="badge badge-featured">Featured</span>' : ''}
              <br>
              <button type="button" class="btn-unhost" onclick="unhostVersion(${escapeHtml(JSON.stringify(String(v.id || '')))}, ${escapeHtml(JSON.stringify(String(v.fileName || '')))}, ${escapeHtml(JSON.stringify(String(projectLabel + ' v' + v.versionNumber || '')))})" style="font-size:11px;">🚫 Unhost</button>
              ${
                v.featuredOnHostedGallery
                  ? `<button type="button" class="btn-unfeature" onclick="setHostedGalleryFeature(${escapeHtml(JSON.stringify(String(v.id || '')))}, ${escapeHtml(JSON.stringify(String(v.fileName || '')))}, false)" style="margin-left:6px;font-size:11px;">Remove from Hosted List</button>`
                  : `<button type="button" class="btn-feature" onclick="setHostedGalleryFeature(${escapeHtml(JSON.stringify(String(v.id || '')))}, ${escapeHtml(JSON.stringify(String(v.fileName || '')))}, true)" style="margin-left:6px;font-size:11px;">Feature on Hosted List</button>`
              }`
            : v.kind === 'submitted' || v.kind === 'admin_return'
            ? `<br><button type="button" class="btn-host" onclick="hostVersion(${escapeHtml(JSON.stringify(String(v.id || '')))}, ${escapeHtml(JSON.stringify(String(projectLabel || '')))}, { studentName: ${escapeHtml(JSON.stringify(String(studentLabel || '')))}, suggestedPath: ${escapeHtml(JSON.stringify(String(currentHostedPath || '')))} })" style="font-size:11px;">🌐 Host this version</button>`
            : '';
        return `<div class="version-row" data-repair-id="${v.kind === 'admin_repair' ? escapeHtml(v.id) : ''}">
          ${kindBadge(v.kind)} v${v.versionNumber} — ${v.submittedAt || v.createdAt ? new Date(v.submittedAt || v.createdAt).toLocaleString() : ''}
          ${v.kind === 'admin_repair' && histHosted ? `<br><strong>Hosted as:</strong> <code>${escapeHtml(histHosted)}</code>` : ''}
          ${links}
          ${note}
          <button type="button" data-action="repair-download" data-version-id="${escapeHtml(v.id)}" data-file-name="${escapeHtml(v.fileName || '')}" style="margin-left:8px;font-size:11px;">Download</button>
          ${repairActions}
          ${hostedControls}
        </div>`;
      })
      .join('');
  } catch (err) {
    panel.innerHTML = 'Could not load history.';
  }
}

document.getElementById('apply-filters')?.addEventListener('click', loadInbox);

function initInbox() {
  const loginRoot = document.getElementById('login-root');
  const main = document.getElementById('main-content');
  if (loginRoot) loginRoot.innerHTML = '';
  if (main) main.style.display = 'block';

  renderAdminNav('submissions');

  loadClassesAndStudents();
  loadInbox();
}

window.openAssignFromRepair = openAssignFromRepair;
window.toggleRepairs = toggleRepairs;
window.hostVersion = hostVersion;
window.downloadVersion = downloadVersion;
window.repairMediaVersion = repairMediaVersion;

requireAdminSession('login-root', initInbox);
