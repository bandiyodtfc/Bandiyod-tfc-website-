/*
 TFC BANDIYOD — BULK MEMBERSHIP PAYMENT v1.0
 Separate admin-only module. Uses the existing members/{number}/payments
 schema so Membership Income v91.0 can publish the collections automatically.
 Monthly fee: ₹50. No Accounts entry is written directly (prevents double counting).
*/

import { getApps, initializeApp } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import {
  getDatabase, ref, get, onValue, runTransaction
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-database.js";
import { firebaseConfig } from "./firebase-config.js";

const app = getApps()[0] || initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getDatabase(app);

const FEE = 50;
const FIRST_PERIOD = "2024-01";
const $ = id => document.getElementById(id);
const safe = value => String(value ?? "").replace(/[&<>"']/g, c => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[c]));

let isAdmin = false;
let allMembers = {};
let loaded = false;
let busy = false;
let stopMembers = null;

function localToday() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(new Date());
  const get = type => parts.find(p => p.type === type)?.value || "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}
function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ""))) return false;
  const d = new Date(`${value}T00:00:00`);
  return !Number.isNaN(d.getTime()) &&
    d.getFullYear() === Number(value.slice(0, 4)) &&
    d.getMonth() + 1 === Number(value.slice(5, 7)) &&
    d.getDate() === Number(value.slice(8, 10));
}
function validPeriod(value) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(String(value || ""));
}
function monthRange(start, end) {
  const result = [];
  let y = Number(start.slice(0, 4));
  let m = Number(start.slice(5, 7));
  const endY = Number(end.slice(0, 4));
  const endM = Number(end.slice(5, 7));
  while (y < endY || (y === endY && m <= endM)) {
    result.push(`${y}-${String(m).padStart(2, "0")}`);
    m++;
    if (m > 12) { m = 1; y++; }
    if (result.length > 1200) throw new Error("Date range is too large.");
  }
  return result;
}
function memberStart(member) {
  const raw = String(member?.joiningDate || "").slice(0, 7);
  return validPeriod(raw) && raw >= FIRST_PERIOD ? raw : FIRST_PERIOD;
}
function isHistoricalPaid(history, period) {
  const [year, month] = period.split("-");
  const value = history?.months?.[year]?.[month];
  return value === "marked_paid" ||
    (value && typeof value === "object" &&
      ["marked_paid", "paid"].includes(value.status));
}
function paidPeriodSet(member, history) {
  const set = new Set();
  for (const [period, payment] of Object.entries(member?.payments || {})) {
    if (validPeriod(period) && payment?.status === "paid") set.add(period);
  }
  for (const period of monthRange(FIRST_PERIOD, localToday().slice(0, 7))) {
    if (isHistoricalPaid(history, period)) set.add(period);
  }
  return set;
}
function formatMoney(value) {
  return "₹" + Number(value || 0).toLocaleString("en-IN");
}
function setStatus(message, error = false) {
  const el = $("bulkPayStatus");
  if (!el) return;
  el.textContent = message;
  el.className = error ? "error" : "muted";
}
function showBulkPanel() {
  const adminPanel = $("admin");
  if (!adminPanel) return;
  [
    "requestsPanel", "membersPanel", "paymentsPanel", "addMemberPanel",
    "archivedMembersPanel", "memberPhotosPanel", "cashPanel",
    "correctionPanel", "accountsPanel"
  ].forEach(id => $(id)?.classList.add("hide"));
  adminPanel.classList.remove("hide");
  $("bulkMembershipPanel")?.classList.remove("hide");
  renderMembers();
  $("bulkMembershipPanel")?.scrollIntoView({ behavior: "smooth", block: "start" });
}
function buildUI() {
  const tabs = $("tabMembers")?.parentElement;
  const adminPanel = $("admin");
  if (!tabs || !adminPanel || $("tabBulkMembership")) return;

  const tab = document.createElement("button");
  tab.id = "tabBulkMembership";
  tab.type = "button";
  tab.className = "secondary";
  tab.textContent = "Bulk Membership Payment";
  tab.addEventListener("click", showBulkPanel);
  tabs.append(tab);

  const panel = document.createElement("section");
  panel.id = "bulkMembershipPanel";
  panel.className = "panel hide";
  panel.innerHTML = `
    <h2>Bulk Membership Payment</h2>
    <p class="notice">Admin only. Record collections only after the money has been received. Monthly fee: ₹50.</p>
    <label for="bulkPaymentDate">Common payment received date</label>
    <input id="bulkPaymentDate" type="date" required>
    <label for="bulkMemberSearch">Search member number or name</label>
    <input id="bulkMemberSearch" type="search" placeholder="Search members...">
    <p class="muted">Enter each selected member's actual received amount. Amount must be a multiple of ₹50. Paid months are assigned to the earliest unpaid months, without changing existing paid or historical records.</p>
    <div class="form-actions">
      <button id="bulkSelectVisible" type="button" class="secondary">Select visible</button>
      <button id="bulkClearSelection" type="button" class="secondary">Clear selection</button>
    </div>
    <div class="scroll">
      <table>
        <thead><tr>
          <th>Select</th><th>Member #</th><th>Name</th><th>Amount (₹)</th><th>Months</th>
        </tr></thead>
        <tbody id="bulkMemberRows"><tr><td colspan="5">Loading members...</td></tr></tbody>
      </table>
    </div>
    <h3 id="bulkGrandTotal">Selected total: ₹0</h3>
    <p id="bulkPayStatus" class="muted" role="status">Loading admin access...</p>
    <button id="bulkSavePayments" type="button" disabled>Save Bulk Payments & Mark Paid</button>
    <p class="muted">Each member is saved independently. If one member fails, successful records remain saved and the result will identify the failed member. No separate Accounts income entry is created.</p>
  `;
  adminPanel.append(panel);

  $("bulkPaymentDate").value = localToday();
  $("bulkMemberSearch").addEventListener("input", renderMembers);
  $("bulkSelectVisible").addEventListener("click", () => {
    document.querySelectorAll("#bulkMemberRows tr[data-number]").forEach(row => {
      const check = row.querySelector(".bulk-check");
      if (check && row.style.display !== "none") check.checked = true;
    });
    updateTotals();
  });
  $("bulkClearSelection").addEventListener("click", () => {
    document.querySelectorAll(".bulk-check").forEach(el => { el.checked = false; });
    updateTotals();
  });
  $("bulkMemberRows").addEventListener("input", event => {
    if (event.target.matches(".bulk-amount")) updateTotals();
  });
  $("bulkMemberRows").addEventListener("change", event => {
    if (event.target.matches(".bulk-check, .bulk-amount")) updateTotals();
  });
  $("bulkSavePayments").addEventListener("click", saveBulkPayments);
}
function activeMember(member) {
  return !!member && !["inactive", "suspended", "archiving", "archived"].includes(member.status);
}
function renderMembers() {
  const tbody = $("bulkMemberRows");
  if (!tbody) return;
  if (!isAdmin || !loaded) {
    tbody.innerHTML = `<tr><td colspan="5">Waiting for admin/member data...</td></tr>`;
    return;
  }
  const search = String($("bulkMemberSearch")?.value || "").trim().toLowerCase();
  const rows = Object.entries(allMembers)
    .filter(([number, member]) => activeMember(member))
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .filter(([number, member]) =>
      !search || number.includes(search) || String(member.name || "").toLowerCase().includes(search)
    );

  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="5">No matching active members.</td></tr>`;
    return;
  }
  tbody.innerHTML = rows.map(([number, member]) => `
    <tr data-number="${safe(number)}">
      <td><input class="bulk-check" type="checkbox" aria-label="Select member ${safe(number)}"></td>
      <td>${safe(number)}</td>
      <td>${safe(member.name || "Member")}</td>
      <td><input class="bulk-amount" type="number" min="0" step="50" value="0" inputmode="numeric" style="max-width:110px" aria-label="Amount for member ${safe(number)}"></td>
      <td class="bulk-month-count">0</td>
    </tr>
  `).join("");
  updateTotals();
}
function updateTotals() {
  let total = 0;
  let count = 0;
  let invalid = false;
  document.querySelectorAll("#bulkMemberRows tr[data-number]").forEach(row => {
    const check = row.querySelector(".bulk-check");
    const input = row.querySelector(".bulk-amount");
    const monthsCell = row.querySelector(".bulk-month-count");
    const amount = Number(input?.value || 0);
    const selected = !!check?.checked;
    if (monthsCell) monthsCell.textContent = amount > 0 && amount % FEE === 0 ? String(amount / FEE) : "—";
    if (selected) {
      count++;
      if (!Number.isSafeInteger(amount) || amount <= 0 || amount % FEE !== 0) invalid = true;
      else total += amount;
    }
  });
  $("bulkGrandTotal").textContent = `Selected: ${count} member(s) | Total: ${formatMoney(total)}`;
  const dateOk = validDate($("bulkPaymentDate")?.value);
  $("bulkSavePayments").disabled = !isAdmin || busy || !loaded || count === 0 || invalid || !dateOk;
}
async function getPendingRequests() {
  const snap = await get(ref(db, "paymentRequests"));
  return snap.val() || {};
}
function requestPeriods(request) {
  if (!request || !["monthly", "yearly", "auto"].includes(request.plan)) return [];
  if (request.plan === "auto" && request.months && typeof request.months === "object") {
    return Object.keys(request.months).filter(p => validPeriod(p) && request.months[p] === true);
  }
  const period = String(request.period || "");
  if (!validPeriod(period)) return [];
  if (request.plan === "monthly") return [period];
  const year = period.slice(0, 4);
  return Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`);
}
function hasPendingOverlap(number, periods, requests) {
  return Object.values(requests).some(request => {
    if (request?.status !== "pending" || String(request.memberNumber) !== String(number)) return false;
    return requestPeriods(request).some(period => periods.includes(period));
  });
}
async function saveOneMember(number, amount, receivedDate, adminUid, batchTimestamp, requests) {
  const memberRef = ref(db, `members/${number}`);
  const [memberSnap, historySnap, correctionSnap] = await Promise.all([
    get(memberRef),
    get(ref(db, `paymentHistory/${number}`)),
    get(ref(db, `paymentCorrections/${number}`))
  ]);
  const member = memberSnap.val();
  if (!activeMember(member) || member.status !== "active") {
    throw new Error("Member is not active.");
  }
  const history = historySnap.val() || {};
  const corrections = correctionSnap.val() || {};
  const paid = paidPeriodSet(member, history);
  const currentPeriod = localToday().slice(0, 7);
  const start = memberStart(member);
  const eligible = monthRange(start, currentPeriod).filter(period => !paid.has(period));
  const monthCount = amount / FEE;
  if (eligible.length < monthCount) {
    throw new Error(`Only ${eligible.length} unpaid month(s) are available through ${currentPeriod}.`);
  }
  const periods = eligible.slice(0, monthCount);

  const hasCancelledRecord = periods.some(period =>
    corrections?.[period]?.state === "cancelled" && member?.payments?.[period]?.status === "paid"
  );
  if (hasCancelledRecord) throw new Error("A cancelled payment record needs admin reconciliation.");

  if (hasPendingOverlap(number, periods, requests)) {
    throw new Error("A pending UPI request overlaps one or more selected months.");
  }

  const result = await runTransaction(memberRef, current => {
    if (!current || current.status !== "active") return;
    const existing = current.payments || {};
    if (periods.some(period =>
      existing[period] != null || isHistoricalPaid(history, period)
    )) return;

    const nextPayments = { ...existing };
    for (const period of periods) {
      nextPayments[period] = {
        status: "paid",
        amount: FEE,
        method: "cash",
        plan: "monthly",
        receivedDate,
        verifiedAt: batchTimestamp,
        verifiedBy: adminUid,
        bulkPayment: true,
        audit: {
          action: "bulk_cash_payment_recorded",
          recordedBy: adminUid,
          recordedAt: batchTimestamp,
          memberNumber: Number(number),
          period,
          receivedAmount: amount,
          batchTimestamp
        }
      };
    }
    return { ...current, payments: nextPayments };
  }, { applyLocally: false });

  if (!result.committed) throw new Error("Payment conflict: a month may have been recorded by another admin.");
  return periods;
}
async function saveBulkPayments() {
  if (!isAdmin || busy || !auth.currentUser) return;
  const receivedDate = $("bulkPaymentDate").value;
  if (!validDate(receivedDate)) {
    setStatus("Enter a valid common payment date.", true);
    return;
  }
  const selected = [...document.querySelectorAll("#bulkMemberRows tr[data-number]")]
    .filter(row => row.querySelector(".bulk-check")?.checked)
    .map(row => ({
      number: row.dataset.number,
      amount: Number(row.querySelector(".bulk-amount")?.value || 0),
      name: allMembers[row.dataset.number]?.name || "Member"
    }));
  if (!selected.length) return setStatus("Select at least one member.", true);
  for (const item of selected) {
    if (!Number.isSafeInteger(item.amount) || item.amount <= 0 || item.amount % FEE !== 0) {
      return setStatus(`Invalid amount for member #${item.number}. Amount must be a positive multiple of ₹50.`, true);
    }
  }
  const total = selected.reduce((sum, item) => sum + item.amount, 0);
  const summary = selected.map(item => `#${item.number} ${item.name}: ${formatMoney(item.amount)} (${item.amount / FEE} month(s))`).join("\n");
  if (!confirm(`Confirm cash received for ${selected.length} member(s)?\n\n${summary}\n\nTotal: ${formatMoney(total)}\nDate: ${receivedDate}\n\nEach member's earliest unpaid months will be marked Paid.`)) return;

  busy = true;
  $("bulkSavePayments").disabled = true;
  setStatus("Checking payment requests and saving records...");
  const adminUid = auth.currentUser.uid;
  const batchTimestamp = Date.now();
  const successes = [];
  const failures = [];
  try {
    for (const item of selected) {
      if (auth.currentUser?.uid !== adminUid || !isAdmin) {
        throw new Error("Admin session changed. Remaining members were not processed.");
      }
      try {
        // Refresh pending requests per member to reduce overlap risk during a long batch.
        const requests = await getPendingRequests();
        const periods = await saveOneMember(
          item.number, item.amount, receivedDate, adminUid, batchTimestamp, requests
        );
        successes.push({ ...item, periods });
      } catch (error) {
        failures.push({ ...item, error: error.message });
      }
      setStatus(`Processed ${successes.length + failures.length} of ${selected.length} member(s)...`);
    }
    const successTotal = successes.reduce((sum, item) => sum + item.amount, 0);
    const failureText = failures.map(item => `#${item.number}: ${item.error}`).join("\n");
    const successText = successes.map(item => `#${item.number}: ${formatMoney(item.amount)} — ${item.periods.join(", ")}`).join("\n");
    setStatus(
      `Completed. Successful: ${successes.length}/${selected.length}; saved total: ${formatMoney(successTotal)}.` +
      (failures.length ? ` Failed: ${failures.length}. See details below.` : " All selected payments were saved.")
    , failures.length > 0);
    const details = [
      successes.length ? "SAVED:\n" + successText : "",
      failures.length ? "NOT SAVED:\n" + failureText : ""
    ].filter(Boolean).join("\n\n");
    if (details) alert(details);

    // Clear only successfully saved rows; failed rows remain selected for review.
    for (const item of successes) {
      const row = [...document.querySelectorAll("#bulkMemberRows tr[data-number]")]
        .find(candidate => candidate.dataset.number === item.number);
      if (row) {
        row.querySelector(".bulk-check").checked = false;
        row.querySelector(".bulk-amount").value = "0";
      }
    }
    updateTotals();
  } catch (error) {
    setStatus("Bulk payment stopped: " + error.message, true);
  } finally {
    busy = false;
    updateTotals();
  }
}

function start() {
  buildUI();
  onAuthStateChanged(auth, async account => {
    isAdmin = false;
    loaded = false;
    allMembers = {};
    if (stopMembers) { stopMembers(); stopMembers = null; }
    if (!account) {
      $("bulkMembershipPanel")?.classList.add("hide");
      return;
    }
    try {
      const adminSnap = await get(ref(db, `admins/${account.uid}`));
      if (auth.currentUser?.uid !== account.uid) return;
      isAdmin = adminSnap.val() === true;
      if (!isAdmin) {
        $("tabBulkMembership")?.classList.add("hide");
        $("bulkMembershipPanel")?.classList.add("hide");
        return;
      }
      $("tabBulkMembership")?.classList.remove("hide");
      stopMembers = onValue(ref(db, "members"), snapshot => {
        if (!isAdmin || auth.currentUser?.uid !== account.uid) return;
        allMembers = snapshot.val() || {};
        loaded = true;
        renderMembers();
        setStatus(`${Object.values(allMembers).filter(activeMember).length} active members loaded.`);
      }, error => setStatus("Member list read failed: " + error.message, true));
    } catch (error) {
      setStatus("Admin verification failed: " + error.message, true);
    }
  });
}
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", start, { once: true });
} else {
  start();
}
console.info("TFC Bulk Membership Payment v1.0 loaded.");
