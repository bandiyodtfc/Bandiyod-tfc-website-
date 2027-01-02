
/*
 TFC BANDIYOD
 BULK MEMBERSHIP PAYMENT v1.2

 - Persistent in-memory pending drafts during member search
 - Multiple member selection
 - Amount and selection preserved
 - Save all selected members
 - Failed records remain selected
 - Successful records cleared
 - ₹50 monthly fee
 - Compatible with Membership Income v91.0
 - No direct Accounts entry
*/

import {
  getApps,
  initializeApp
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";

import {
  getAuth,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";

import {
  getDatabase,
  ref,
  get,
  onValue,
  runTransaction
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-database.js";

import { firebaseConfig } from "./firebase-config.js";

const app = getApps()[0] || initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getDatabase(app);

const FEE = 50;
const FIRST_PERIOD = "2024-01";

const $ = id => document.getElementById(id);

const safe = value =>
  String(value ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[c]));

let isAdmin = false;
let allMembers = {};
let loaded = false;
let busy = false;
let stopMembers = null;

// Pending drafts survive member searches and table redraws.
let pendingDrafts = {};

// --------------------------------------------------
// DATE HELPERS
// --------------------------------------------------

function localToday() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());

  const get = type =>
    parts.find(p => p.type === type)?.value || "";

  return `${get("year")}-${get("month")}-${get("day")}`;
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ""))) {
    return false;
  }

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

    if (m > 12) {
      m = 1;
      y++;
    }

    if (result.length > 1200) {
      throw new Error("Date range is too large.");
    }
  }

  return result;
}

function memberStart(member) {
  const raw = String(member?.joiningDate || "").slice(0, 7);

  return validPeriod(raw) && raw >= FIRST_PERIOD
    ? raw
    : FIRST_PERIOD;
}

// Return a YYYY-MM period shifted by a whole number of months.
function addMonths(period, count) {
  const [year, month] = period.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1 + count, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function isHistoricalPaid(history, period) {
  const [year, month] = period.split("-");

  const value = history?.months?.[year]?.[month];

  return value === "marked_paid" ||
    (
      value &&
      typeof value === "object" &&
      ["marked_paid", "paid"].includes(value.status)
    );
}

function paidPeriodSet(member, history) {
  const set = new Set();

  for (const [period, payment] of Object.entries(
    member?.payments || {}
  )) {
    if (validPeriod(period) && payment?.status === "paid") {
      set.add(period);
    }
  }

  for (const period of monthRange(
    FIRST_PERIOD,
    localToday().slice(0, 7)
  )) {
    if (isHistoricalPaid(history, period)) {
      set.add(period);
    }
  }

  return set;
}

function formatMoney(value) {
  return "₹" + Number(value || 0).toLocaleString("en-IN");
}

// --------------------------------------------------
// STATUS
// --------------------------------------------------

function setStatus(message, error = false) {
  const el = $("bulkPayStatus");

  if (!el) return;

  el.textContent = message;
  el.className = error ? "error" : "muted";
}

// --------------------------------------------------
// ADMIN PANEL
// --------------------------------------------------

function showBulkPanel() {
  const adminPanel = $("admin");

  if (!adminPanel) return;

  [
    "requestsPanel",
    "membersPanel",
    "paymentsPanel",
    "addMemberPanel",
    "archivedMembersPanel",
    "memberPhotosPanel",
    "cashPanel",
    "correctionPanel",
    "accountsPanel"
  ].forEach(id => $(id)?.classList.add("hide"));

  adminPanel.classList.remove("hide");

  $("bulkMembershipPanel")?.classList.remove("hide");

  renderMembers();

  $("bulkMembershipPanel")?.scrollIntoView({
    behavior: "smooth",
    block: "start"
  });
}

// --------------------------------------------------
// BUILD UI
// --------------------------------------------------

function buildUI() {
  const tabs = $("tabMembers")?.parentElement;
  const adminPanel = $("admin");

  if (!tabs || !adminPanel || $("tabBulkMembership")) {
    return;
  }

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

    <p class="notice">
      Admin only. Record collections only after the money has been received.
      Monthly fee: ₹50.
    </p>

    <label for="bulkPaymentDate">
      Common payment received date
    </label>

    <input
      id="bulkPaymentDate"
      type="date"
      required
    >

    <label for="bulkMemberSearch">
      Search member number or name
    </label>

    <input
      id="bulkMemberSearch"
      type="search"
      placeholder="Search members..."
    >

    <p class="muted">
      Amount must be a multiple of ₹50.
      Search another member without losing previous selections.
      Paid months are assigned to earliest unpaid months.
    </p>

    <div class="form-actions">

      <button
        id="bulkSelectVisible"
        type="button"
        class="secondary"
      >
        Select visible
      </button>

      <button
        id="bulkClearSelection"
        type="button"
        class="secondary"
      >
        Clear selection
      </button>

    </div>

    <div class="scroll">

      <table>

        <thead>
          <tr>
            <th>Select</th>
            <th>Member #</th>
            <th>Name</th>
            <th>Amount (₹)</th>
            <th>Months</th>
          </tr>
        </thead>

        <tbody id="bulkMemberRows">

          <tr>
            <td colspan="5">Loading members...</td>
          </tr>

        </tbody>

      </table>

    </div>

    <h3 id="bulkGrandTotal">
      Selected: 0 member(s) | Total: ₹0
    </h3>

    <p
      id="bulkPayStatus"
      class="muted"
      role="status"
    >
      Loading admin access...
    </p>

    <button
      id="bulkSavePayments"
      type="button"
      disabled
    >
      SAVE ALL — Bulk Payments & Mark Paid
    </button>

    <p class="muted">
      Each member is saved independently.
      Failed records remain selected for review.
      No separate Accounts income entry is created.
    </p>
  `;

  adminPanel.append(panel);

  $("bulkPaymentDate").value = localToday();

  // Search: drafts are preserved.
  $("bulkMemberSearch").addEventListener(
    "input",
    renderMembers
  );

  // Select all visible members.
  $("bulkSelectVisible").addEventListener("click", () => {

    document.querySelectorAll(
      "#bulkMemberRows tr[data-number]"
    ).forEach(row => {

      const number = row.dataset.number;

      if (!pendingDrafts[number]) {
        pendingDrafts[number] = {
          selected: false,
          amount: 0
        };
      }

      pendingDrafts[number].selected = true;

    });

    renderMembers();

  });

  // Unselect all without deleting amounts.
  $("bulkClearSelection").addEventListener("click", () => {

    Object.values(pendingDrafts).forEach(draft => {
      draft.selected = false;
    });

    renderMembers();

  });

  // Preserve amount while typing.
  $("bulkMemberRows").addEventListener("input", event => {

    const row = event.target.closest("tr[data-number]");

    if (!row) return;

    if (!event.target.matches(".bulk-amount")) return;

    const number = row.dataset.number;

    pendingDrafts[number] ||= {
      selected: false,
      amount: 0
    };

    pendingDrafts[number].amount =
      Number(event.target.value || 0);

    updateTotals();

  });

  // Preserve checkbox selection.
  $("bulkMemberRows").addEventListener("change", event => {

    const row = event.target.closest("tr[data-number]");

    if (!row) return;

    const number = row.dataset.number;

    pendingDrafts[number] ||= {
      selected: false,
      amount: 0
    };

    if (event.target.matches(".bulk-check")) {

      pendingDrafts[number].selected =
        event.target.checked;

    }

    if (event.target.matches(".bulk-amount")) {

      pendingDrafts[number].amount =
        Number(event.target.value || 0);

    }

    updateTotals();

  });

  $("bulkPaymentDate").addEventListener(
    "change",
    updateTotals
  );

  $("bulkSavePayments").addEventListener(
    "click",
    saveBulkPayments
  );
}

// --------------------------------------------------
// MEMBER STATUS
// --------------------------------------------------

function activeMember(member) {
  return !!member &&
    ![
      "inactive",
      "suspended",
      "archiving",
      "archived"
    ].includes(member.status);
}

// --------------------------------------------------
// RENDER MEMBERS
// --------------------------------------------------

function renderMembers() {

  const tbody = $("bulkMemberRows");

  if (!tbody) return;

  if (!isAdmin || !loaded) {

    tbody.innerHTML = `
      <tr>
        <td colspan="5">
          Waiting for admin/member data...
        </td>
      </tr>
    `;

    return;
  }

  const search = String(
    $("bulkMemberSearch")?.value || ""
  ).trim().toLowerCase();

  const rows = Object.entries(allMembers)

    .filter(([number, member]) =>
      activeMember(member)
    )

    .sort((a, b) =>
      Number(a[0]) - Number(b[0])
    )

    .filter(([number, member]) =>
      !search ||
      number.includes(search) ||
      String(member.name || "")
        .toLowerCase()
        .includes(search)
    );

  if (!rows.length) {

    tbody.innerHTML = `
      <tr>
        <td colspan="5">
          No matching active members.
        </td>
      </tr>
    `;

    updateTotals();

    return;
  }

  tbody.innerHTML = rows.map(([number, member]) => {

    const draft = pendingDrafts[number] || {
      selected: false,
      amount: 0
    };

    const amount = Number(draft.amount || 0);

    const months =
      amount > 0 && amount % FEE === 0
        ? amount / FEE
        : "—";

    return `

      <tr data-number="${safe(number)}">

        <td>

          <input
            class="bulk-check"
            type="checkbox"
            ${draft.selected ? "checked" : ""}
            aria-label="Select member ${safe(number)}"
          >

        </td>

        <td>${safe(number)}</td>

        <td>${safe(member.name || "Member")}</td>

        <td>

          <input
            class="bulk-amount"
            type="number"
            min="0"
            step="50"
            value="${amount}"
            inputmode="numeric"
            style="max-width:110px"
            aria-label="Amount for member ${safe(number)}"
          >

        </td>

        <td class="bulk-month-count">
          ${months}
        </td>

      </tr>

    `;

  }).join("");

  updateTotals();
}

// --------------------------------------------------
// UPDATE TOTALS
// --------------------------------------------------

function updateTotals() {

  let total = 0;
  let count = 0;
  let invalid = false;

  // Count every selected draft, including hidden search results.
  for (const draft of Object.values(pendingDrafts)) {

    if (!draft.selected) continue;

    const amount = Number(draft.amount || 0);

    count++;

    if (
      !Number.isSafeInteger(amount) ||
      amount <= 0 ||
      amount % FEE !== 0
    ) {

      invalid = true;

    } else {

      total += amount;

    }

  }

  // Update visible month counts.
  document.querySelectorAll(
    "#bulkMemberRows tr[data-number]"
  ).forEach(row => {

    const input = row.querySelector(".bulk-amount");
    const cell = row.querySelector(".bulk-month-count");

    const amount = Number(input?.value || 0);

    if (cell) {

      cell.textContent =
        amount > 0 && amount % FEE === 0
          ? String(amount / FEE)
          : "—";

    }

  });

  $("bulkGrandTotal").textContent =
    `Selected: ${count} member(s) | Total: ${formatMoney(total)}`;

  const dateOk = validDate(
    $("bulkPaymentDate")?.value
  );

  $("bulkSavePayments").disabled =
    !isAdmin ||
    busy ||
    !loaded ||
    count === 0 ||
    invalid ||
    !dateOk;
}

// --------------------------------------------------
// PAYMENT REQUEST HELPERS
// --------------------------------------------------

async function getPendingRequests() {

  const snap = await get(
    ref(db, "paymentRequests")
  );

  return snap.val() || {};

}

function requestPeriods(request) {

  if (
    !request ||
    !["monthly", "yearly", "auto"].includes(request.plan)
  ) {
    return [];
  }

  if (
    request.plan === "auto" &&
    request.months &&
    typeof request.months === "object"
  ) {

    return Object.keys(request.months)
      .filter(period =>
        validPeriod(period) &&
        request.months[period] === true
      );

  }

  const period = String(request.period || "");

  if (!validPeriod(period)) return [];

  if (request.plan === "monthly") {
    return [period];
  }

  const year = period.slice(0, 4);

  return Array.from(
    { length: 12 },
    (_, i) =>
      `${year}-${String(i + 1).padStart(2, "0")}`
  );

}

function hasPendingOverlap(number, periods, requests) {

  return Object.values(requests).some(request => {

    if (
      request?.status !== "pending" ||
      String(request.memberNumber) !== String(number)
    ) {
      return false;
    }

    return requestPeriods(request).some(period =>
      periods.includes(period)
    );

  });

}

// --------------------------------------------------
// SAVE ONE MEMBER
// --------------------------------------------------

async function saveOneMember(
  number,
  amount,
  receivedDate,
  adminUid,
  batchTimestamp,
  requests
) {

  const memberRef = ref(db, `members/${number}`);

  const [
    memberSnap,
    historySnap,
    correctionSnap
  ] = await Promise.all([

    get(memberRef),

    get(ref(db, `paymentHistory/${number}`)),

    get(ref(db, `paymentCorrections/${number}`))

  ]);

  const member = memberSnap.val();

  if (
    !activeMember(member) ||
    member.status !== "active"
  ) {

    throw new Error("Member is not active.");

  }

  const history = historySnap.val() || {};
  const corrections = correctionSnap.val() || {};

  // Continue from the latest month already marked Paid.
  // Do not stop at the current calendar month: advance into future months
  // when the amount received covers more than the remaining current-year dues.
  const paid = paidPeriodSet(member, history);
  const start = memberStart(member);

  const latestPaid = [...paid]
    .filter(period => period >= start)
    .sort()
    .at(-1);

  const firstNewPeriod = latestPaid
    ? addMonths(latestPaid, 1)
    : start;

  const monthCount = amount / FEE;
  const periods = monthRange(
    firstNewPeriod,
    addMonths(firstNewPeriod, monthCount - 1)
  );

  const hasCancelledRecord = periods.some(period =>

    corrections?.[period]?.state === "cancelled" &&
    member?.payments?.[period]?.status === "paid"

  );

  if (hasCancelledRecord) {

    throw new Error(
      "A cancelled payment record needs admin reconciliation."
    );

  }

  if (hasPendingOverlap(number, periods, requests)) {

    throw new Error(
      "A pending UPI request overlaps one or more selected months."
    );

  }

  const result = await runTransaction(

    memberRef,

    current => {

      if (
        !current ||
        current.status !== "active"
      ) {
        return;
      }

      const existing = current.payments || {};

      if (
        periods.some(period =>
          existing[period] != null ||
          isHistoricalPaid(history, period)
        )
      ) {
        return;
      }

      const nextPayments = {
        ...existing
      };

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

      return {
        ...current,
        payments: nextPayments
      };

    },

    {
      applyLocally: false
    }

  );

  if (!result.committed) {

    throw new Error(
      "Payment conflict: a month may have been recorded by another admin."
    );

  }

  return periods;

}

// --------------------------------------------------
// SAVE ALL
// --------------------------------------------------

async function saveBulkPayments() {

  if (
    !isAdmin ||
    busy ||
    !auth.currentUser
  ) {
    return;
  }

  const receivedDate = $("bulkPaymentDate").value;

  if (!validDate(receivedDate)) {

    setStatus(
      "Enter a valid common payment date.",
      true
    );

    return;

  }

  // Read all selected drafts, including members hidden by search.
  const selected = Object.entries(pendingDrafts)

    .filter(([number, draft]) =>
      draft.selected &&
      allMembers[number]
    )

    .map(([number, draft]) => ({

      number,

      amount: Number(draft.amount || 0),

      name: allMembers[number]?.name || "Member"

    }));

  if (!selected.length) {

    setStatus(
      "Select at least one member.",
      true
    );

    return;

  }

  for (const item of selected) {

    if (
      !Number.isSafeInteger(item.amount) ||
      item.amount <= 0 ||
      item.amount % FEE !== 0
    ) {

      setStatus(
        `Invalid amount for member #${item.number}. Amount must be a positive multiple of ₹50.`,
        true
      );

      return;

    }

  }

  const total = selected.reduce(
    (sum, item) => sum + item.amount,
    0
  );

  const summary = selected.map(item =>

    `#${item.number} ${item.name}: ${formatMoney(item.amount)} (${item.amount / FEE} month(s))`

  ).join("\n");

  if (!confirm(

    `Confirm cash received for ${selected.length} member(s)?\n\n` +
    summary +
    `\n\nTotal: ${formatMoney(total)}` +
    `\nDate: ${receivedDate}` +
    `\n\nEach member's earliest unpaid months will be marked Paid.`

  )) {
    return;
  }

  busy = true;

  updateTotals();

  setStatus(
    "Checking payment requests and saving records..."
  );

  const adminUid = auth.currentUser.uid;

  const batchTimestamp = Date.now();

  const successes = [];
  const failures = [];

  try {

    for (const item of selected) {

      if (
        auth.currentUser?.uid !== adminUid ||
        !isAdmin
      ) {

        throw new Error(
          "Admin session changed. Remaining members were not processed."
        );

      }

      try {

        const requests = await getPendingRequests();

        const periods = await saveOneMember(

          item.number,

          item.amount,

          receivedDate,

          adminUid,

          batchTimestamp,

          requests

        );

        successes.push({
          ...item,
          periods
        });

      } catch (error) {

        failures.push({
          ...item,
          error: error.message
        });

      }

      setStatus(
        `Processed ${successes.length + failures.length} of ${selected.length} member(s)...`
      );

    }

    const successTotal = successes.reduce(
      (sum, item) => sum + item.amount,
      0
    );

    const failureText = failures.map(item =>

      `#${item.number}: ${item.error}`

    ).join("\n");

    const successText = successes.map(item =>

      `#${item.number}: ${formatMoney(item.amount)} — ${item.periods.join(", ")}`

    ).join("\n");

    setStatus(

      `Completed. Successful: ${successes.length}/${selected.length}; saved total: ${formatMoney(successTotal)}.` +

      (
        failures.length
          ? ` Failed: ${failures.length}. See details below.`
          : " All selected payments were saved."
      ),

      failures.length > 0

    );

    const details = [

      successes.length
        ? "SAVED:\n" + successText
        : "",

      failures.length
        ? "NOT SAVED:\n" + failureText
        : ""

    ].filter(Boolean).join("\n\n");

    if (details) {
      alert(details);
    }

    // Remove only successful drafts.
    // Failed drafts remain available for correction and retry.
    for (const item of successes) {

      delete pendingDrafts[item.number];

    }

    renderMembers();

    updateTotals();

  } catch (error) {

    setStatus(
      "Bulk payment stopped: " + error.message,
      true
    );

  } finally {

    busy = false;

    updateTotals();

  }

}

// --------------------------------------------------
// START / ADMIN AUTHENTICATION
// --------------------------------------------------

function start() {

  buildUI();

  onAuthStateChanged(auth, async account => {

    isAdmin = false;

    loaded = false;

    allMembers = {};

    pendingDrafts = {};

    if (stopMembers) {

      stopMembers();

      stopMembers = null;

    }

    if (!account) {

      $("bulkMembershipPanel")?.classList.add("hide");

      $("tabBulkMembership")?.classList.add("hide");

      return;

    }

    try {

      const adminSnap = await get(
        ref(db, `admins/${account.uid}`)
      );

      if (auth.currentUser?.uid !== account.uid) {
        return;
      }

      isAdmin = adminSnap.val() === true;

      if (!isAdmin) {

        $("tabBulkMembership")?.classList.add("hide");

        $("bulkMembershipPanel")?.classList.add("hide");

        return;

      }

      $("tabBulkMembership")?.classList.remove("hide");

      stopMembers = onValue(

        ref(db, "members"),

        snapshot => {

          if (
            !isAdmin ||
            auth.currentUser?.uid !== account.uid
          ) {
            return;
          }

          allMembers = snapshot.val() || {};

          loaded = true;

          renderMembers();

          setStatus(
            `${Object.values(allMembers).filter(activeMember).length} active members loaded.`
          );

        },

        error => {

          setStatus(
            "Member list read failed: " + error.message,
            true
          );

        }

      );

    } catch (error) {

      setStatus(
        "Admin verification failed: " + error.message,
        true
      );

    }

  });

}

// --------------------------------------------------
// INITIALIZE
// --------------------------------------------------

if (document.readyState === "loading") {

  document.addEventListener(
    "DOMContentLoaded",
    start,
    { once: true }
  );

} else {

  start();

}

console.info(
  "TFC Bulk Membership Payment v1.2 loaded."
);
