import { initializeApp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import { getDatabase, ref, set, update, onValue, remove, get } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-database.js";
import {
  normalizeTenantId,
  setActiveTenantId,
  getActiveTenantId,
  getActiveTenantMode,
  clearActiveTenantId,
  tenantPath,
  resolveTenantAccess
} from "./tenant.js";

const firebaseConfig = {
  apiKey: "AIzaSyAPqOEEIPaBsmoSHrxtjwiWBqRPKR_Z_hE",
  authDomain: "dbchothuexe-31065.firebaseapp.com",
  databaseURL: "https://dbchothuexe-31065-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "dbchothuexe-31065",
  storageBucket: "dbchothuexe-31065.firebasestorage.app",
  messagingSenderId: "643173690461",
  appId: "1:643173690461:web:8b255b8c9c10a9364331b4",
  measurementId: "G-PZW3F3GGFJ"
};

const app = initializeApp(firebaseConfig);
const db = getDatabase(app);

// Local State Engine
let localCarsData = {};
let localBookingsData = {};
let localCustomersData = {};
let localHistoryData = {};
let localCashflowData = {};
let localStaffData = {};
let localSettingsData = {};
let localAuditLogsData = {};
let currentLoggedUser = null;
let currentTenantId = getActiveTenantId();
let currentTenantMode = getActiveTenantMode(); // "TENANTS" | "LEGACY"
let syncUnsubscribers = [];
let licenseUnsubscriber = null;
let html5QrCodeScanner = null;
let cccdHtml5QrCode = null;
let activeBaseAmount = 0;
let activeDepositAmount = 0;
let dispatchSigPadInstance = null;
let revenueChartInstance = null;
let statusChartInstance = null;
let currentMaintFilter = 'ALL';
let uploadedDispatchImages = [];
let maintenanceCarChangeBound = false;
let isEditingBookingSubmitBusy = false;

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function getTenantIdOrThrow() {
    const tid = normalizeTenantId(currentTenantId || currentLoggedUser?.tenant_id || getActiveTenantId());
    if (!tid) throw new Error("Chưa xác định Mã Khách Hàng (tenant_id).");
    currentTenantId = tid;
    return tid;
}

function tPath(subPath, tidOverride = null, modeOverride = null) {
    const tid = tidOverride ? normalizeTenantId(tidOverride) : getTenantIdOrThrow();
    const mode = modeOverride || currentTenantMode || getActiveTenantMode();
    return tenantPath(tid, subPath, mode);
}

function tRef(subPath) {
    return ref(db, tPath(subPath));
}

function updateTenantHeaderBadge() {
    const badge = document.getElementById('header-tenant-badge');
    const infoTenant = document.getElementById('info-lic-tenant-id');
    const tid = normalizeTenantId(currentTenantId || getActiveTenantId());
    if (badge) {
        badge.textContent = tid || 'KH----';
    }
    if (infoTenant) {
        infoTenant.textContent = tid || '--';
    }
}

function resetLocalTenantState() {
    localCarsData = {};
    localBookingsData = {};
    localCustomersData = {};
    localHistoryData = {};
    localCashflowData = {};
    localStaffData = {};
    localSettingsData = {};
    localAuditLogsData = {};
    renderDashboardCounters();
    renderCarCards();
    renderCustomerCards();
    renderBookingCards();
    renderTodayReturns();
    renderTodayDispatch();
    renderHistoryCards();
    renderFinanceList();
    renderStaffCards();
    renderAuditLogsList();
}

function stopRealtimeSync() {
    syncUnsubscribers.forEach((unsub) => {
        try { unsub(); } catch (_) {}
    });
    syncUnsubscribers = [];
}

function getEffectiveRole() {
    return (currentLoggedUser?.role || window.currentUserRole || 'DISPATCHER').toUpperCase();
}

function getEffectivePermissions() {
    if (Array.isArray(currentLoggedUser?.permissions)) return currentLoggedUser.permissions;
    if (Array.isArray(window.currentUserPermissions)) return window.currentUserPermissions;
    return [];
}

function canManageSensitiveRecords() {
    const role = getEffectiveRole();
    return role === 'ADMIN' || role === 'MANAGER';
}

function setActiveSession(user, showGreeting = false, mode = currentTenantMode) {
    const tid = normalizeTenantId(user?.tenant_id || currentTenantId || getActiveTenantId());
    if (!tid) return;

    currentTenantMode = mode === "LEGACY" ? "LEGACY" : "TENANTS";
    currentTenantId = setActiveTenantId(tid, currentTenantMode);

    const normalizedUser = { ...user, tenant_id: tid, tenant_mode: currentTenantMode };
    currentLoggedUser = normalizedUser;
    window.currentTenantId = tid;
    window.currentTenantMode = currentTenantMode;
    window.currentUserRole = normalizedUser.role || 'DISPATCHER';
    window.currentUserPermissions = Array.isArray(normalizedUser.permissions) ? normalizedUser.permissions : [];
    localStorage.setItem('ht_rental_logged_user', JSON.stringify(normalizedUser));

    updateTenantHeaderBadge();
    applyUserPermissions(normalizedUser);
    document.getElementById('login-modal')?.classList.add('hidden');
    initRealtimeSync();
    ensureDefaultAdminAccount(tid, currentTenantMode);

    if (typeof renderFinanceList === 'function') renderFinanceList();
    if (typeof renderHistoryCards === 'function') renderHistoryCards();
    if (showGreeting) {
        alert(`Xin chào ${normalizedUser.fullname} (${tid})! Đăng nhập thành công.`);
    }
}

// ==========================================
// 1. REALTIME SYNC ENGINE (SCOPED BY TENANT / LEGACY)
// ==========================================
function initRealtimeSync() {
    stopRealtimeSync();
    const tid = normalizeTenantId(currentTenantId || getActiveTenantId());
    const mode = currentTenantMode || getActiveTenantMode();
    if (!tid) return;

    const bind = (subPath, onData) => {
        const unsub = onValue(ref(db, tenantPath(tid, subPath, mode)), (snapshot) => {
            onData(snapshot.val() || {});
        });
        syncUnsubscribers.push(unsub);
    };

    bind('cars', (val) => {
        localCarsData = val;
        renderDashboardCounters();
        renderCarCards();
        showCarSuggestions();
        if (typeof renderMaintenanceAlerts === 'function') renderMaintenanceAlerts();
        if (typeof renderCharts === 'function') renderCharts();
    });

    bind('customers', (val) => {
        localCustomersData = val;
        renderCustomerCards();
    });

    bind('bookings', (val) => {
        localBookingsData = val;
        renderBookingCards();
        renderTodayReturns();
        renderTodayDispatch();
        renderDashboardCounters();
        renderHistoryCards();
    });

    bind('history', (val) => {
        localHistoryData = val;
        renderHistoryCards();
        renderDashboardCounters();
        if (typeof renderCharts === 'function') renderCharts();
    });

    bind('cashflow', (val) => {
        localCashflowData = val;
        renderFinanceList();
    });

    bind('staff', (val) => {
        localStaffData = val;
        renderStaffCards();
    });

    bind('settings', (val) => {
        localSettingsData = val;
        applySettingsToUI();
    });

    bind('audit_logs', (val) => {
        localAuditLogsData = val;
        renderAuditLogsList();
    });
}

// ==========================================
// 2. GLOBAL CONTROLS & MODALS
// ==========================================
window.openBookingModal = function() {
    document.getElementById('booking-form')?.reset();
    const display = document.getElementById('book-total-display');
    if (display) {
        display.innerText = "0 đ";
        display.setAttribute('data-total-value', '0');
    }
    const hiddenId = document.getElementById('book-selected-car-id');
    if (hiddenId) hiddenId.value = '';
    document.getElementById('booking-modal')?.classList.remove('hidden');
};

window.closeBookingModal = function() {
    document.getElementById('booking-modal')?.classList.add('hidden');
};

window.openAddCarModal = function() {
    document.getElementById('car-form')?.reset();
    const carIdNode = document.getElementById('car-id');
    if (carIdNode) {
        carIdNode.value = '';
        carIdNode.readOnly = false;
    }
    const modalTitle = document.getElementById('modal-title');
    if (modalTitle) modalTitle.innerText = "Thêm Xe Mới";
    document.getElementById('car-modal')?.classList.remove('hidden');
};

window.closeCarModal = function() {
    document.getElementById('car-modal')?.classList.add('hidden');
};

window.openSubMenu = function() {
    document.getElementById('submenu-modal')?.classList.remove('hidden');
};

window.closeSubMenu = function() {
    document.getElementById('submenu-modal')?.classList.add('hidden');
};

window.selectSubTab = function(tabName) {
    closeSubMenu();
    switchTab(tabName);
};

window.switchTab = function(tabName) {
    const role = getEffectiveRole();
    const permissions = getEffectivePermissions();

    if (role !== 'ADMIN') {
        const restrictedTabs = ['dashboard', 'cars', 'bookings', 'finance', 'customers', 'maintenance', 'reports', 'history', 'staff', 'settings', 'license'];
        if (restrictedTabs.includes(tabName) && !permissions.includes(tabName)) {
            alert("⚠️ Bạn không có quyền truy cập vào chức năng này theo phân quyền của tài khoản!");
            return;
        }
    }

    document.querySelectorAll('.tab-section').forEach(s => s.classList.remove('active'));
    document.getElementById(`tab-content-${tabName}`)?.classList.add('active');

    const primaryTabs = ['dashboard', 'cars', 'bookings', 'finance'];
    primaryTabs.forEach(t => {
        const btn = document.getElementById(`nav-${t}`);
        if (btn) {
            btn.className = (t === tabName)
                ? "flex flex-col items-center gap-1 text-emerald-600 font-bold"
                : "flex flex-col items-center gap-1 text-slate-400 font-semibold";
        }
    });

    const moreBtn = document.getElementById('nav-more');
    if (moreBtn) {
        moreBtn.className = !primaryTabs.includes(tabName)
            ? "flex flex-col items-center gap-1 text-emerald-600 font-bold"
            : "flex flex-col items-center gap-1 text-slate-400 font-semibold";
    }

    if (tabName === 'reports') {
        setTimeout(() => { renderAdvancedReports(); }, 150);
    }
};

// ==========================================
// 3. AUDIT LOGS (NHẬT KÝ THAY ĐỔI) ENGINE
// ==========================================
function recordAuditLog(actionType, targetId, details) {
    const tid = normalizeTenantId(currentTenantId || getActiveTenantId());
    if (!tid) return;

    const logId = "LOG" + Date.now();
    const currentUser = currentLoggedUser
        ? `${currentLoggedUser.fullname} (${currentLoggedUser.phone})`
        : "Hệ thống";

    const logData = {
        tenant_id: tid,
        action: actionType,
        target_id: targetId,
        user: currentUser,
        details: details,
        created_at: new Date().toISOString()
    };

    set(ref(db, tPath(`audit_logs/${logId}`, tid)), logData);
}

window.openAuditLogsModal = function() {
    renderAuditLogsList();
    document.getElementById('audit-logs-modal')?.classList.remove('hidden');
};

window.closeAuditLogsModal = function() {
    document.getElementById('audit-logs-modal')?.classList.add('hidden');
};

function renderAuditLogsList() {
    const list = document.getElementById('audit-logs-list');
    if (!list) return;
    list.innerHTML = '';

    Object.keys(localAuditLogsData).reverse().forEach(id => {
        const lg = localAuditLogsData[id];
        let actionBadge = '<span class="bg-emerald-100 text-emerald-700 font-bold px-1.5 py-0.5 rounded text-[9px]">TẠO MỚI</span>';
        if (lg.action === 'DELETE') {
            actionBadge = '<span class="bg-rose-100 text-rose-700 font-bold px-1.5 py-0.5 rounded text-[9px]">XÓA</span>';
        } else if (lg.action === 'UPDATE') {
            actionBadge = '<span class="bg-amber-100 text-amber-800 font-bold px-1.5 py-0.5 rounded text-[9px]">SỬA</span>';
        } else if (lg.action === 'COMPLETE') {
            actionBadge = '<span class="bg-blue-100 text-blue-700 font-bold px-1.5 py-0.5 rounded text-[9px]">HOÀN TẤT</span>';
        }

        list.innerHTML += `
            <div class="p-3 bg-slate-50 border border-slate-200 rounded-2xl space-y-1">
                <div class="flex justify-between items-center">
                    <div class="flex items-center gap-1.5">
                        ${actionBadge}
                        <b class="text-slate-800">${escapeHtml(lg.target_id)}</b>
                    </div>
                    <span class="text-[10px] font-mono text-slate-400">${new Date(lg.created_at).toLocaleString('vi-VN')}</span>
                </div>
                <p class="text-[11px] text-slate-600">👤 Thực hiện: <b>${escapeHtml(lg.user)}</b></p>
                <p class="text-[11px] text-slate-500 bg-white p-2 rounded-xl border border-slate-100 font-mono">${escapeHtml(lg.details)}</p>
            </div>`;
    });

    if (list.innerHTML === '') {
        list.innerHTML = `<div class="p-6 text-center text-slate-400 text-xs">Chưa có lịch sử nhật ký thay đổi nào.</div>`;
    }
}

// ==========================================
// 4. BÁO CÁO KINH DOANH NÂNG CAO ENGINE
// ==========================================
window.handleReportRangeChange = function() {
    const range = document.getElementById('rpt-filter-range')?.value;
    const customDiv = document.getElementById('rpt-custom-dates');
    if (range === 'CUSTOM') {
        customDiv?.classList.remove('hidden');
    } else {
        customDiv?.classList.add('hidden');
        renderAdvancedReports();
    }
};

window.renderAdvancedReports = function() {
    const range = document.getElementById('rpt-filter-range')?.value || 'THIS_MONTH';
    const now = new Date();
    let startDate = new Date();
    let endDate = new Date();

    if (range === 'THIS_MONTH') {
        startDate = new Date(now.getFullYear(), now.getMonth(), 1);
        endDate = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59);
    } else if (range === 'LAST_MONTH') {
        startDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
        endDate = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59);
    } else if (range === '7_DAYS') {
        startDate = new Date();
        startDate.setDate(now.getDate() - 7);
        startDate.setHours(0, 0, 0, 0);
        endDate = new Date();
    } else if (range === 'CUSTOM') {
        const dFrom = document.getElementById('rpt-date-from')?.value;
        const dTo = document.getElementById('rpt-date-to')?.value;
        if (dFrom) startDate = new Date(dFrom);
        if (dTo) {
            endDate = new Date(dTo);
            endDate.setHours(23, 59, 59);
        }
    }

    let totalRevenue = 0;
    const carRevenueMap = {};
    const customerRevenueMap = {};
    const vehicleTypeRevenueMap = { 'Tay ga': 0, 'Xe số': 0, 'Côn tay': 0 };

    Object.values(localHistoryData).forEach(hs => {
        const completedAt = hs.completed_at ? new Date(hs.completed_at) : null;
        if (completedAt && completedAt >= startDate && completedAt <= endDate) {
            const collected = Number(hs.final_collected || 0);
            totalRevenue += collected;

            if (hs.car_id) {
                carRevenueMap[hs.car_id] = (carRevenueMap[hs.car_id] || 0) + collected;
                const carObj = localCarsData[hs.car_id];
                const type = carObj?.type || 'Tay ga';
                vehicleTypeRevenueMap[type] = (vehicleTypeRevenueMap[type] || 0) + collected;
            }

            if (hs.customer_id) {
                if (!customerRevenueMap[hs.customer_id]) {
                    customerRevenueMap[hs.customer_id] = { name: hs.customer_name, total: 0, count: 0 };
                }
                customerRevenueMap[hs.customer_id].total += collected;
                customerRevenueMap[hs.customer_id].count += 1;
            }
        }
    });

    let totalExpense = 0;
    Object.values(localCashflowData).forEach(cf => {
        if (cf.type === 'EXPENSE') {
            const createdAt = cf.created_at ? new Date(cf.created_at) : null;
            if (createdAt && createdAt >= startDate && createdAt <= endDate) {
                totalExpense += Number(cf.amount || 0);
            }
        }
    });

    const profit = totalRevenue - totalExpense;
    const totalCars = Object.keys(localCarsData).length;
    const rentedCars = Object.values(localCarsData).filter(c => (c.status || '').toLowerCase() === 'rented').length;
    const occupancyRate = totalCars > 0 ? Math.round((rentedCars / totalCars) * 100) : 0;

    if (document.getElementById('rpt-kpi-revenue')) document.getElementById('rpt-kpi-revenue').innerText = totalRevenue.toLocaleString('vi-VN') + " đ";
    if (document.getElementById('rpt-kpi-expense')) document.getElementById('rpt-kpi-expense').innerText = totalExpense.toLocaleString('vi-VN') + " đ";

    const profitNode = document.getElementById('rpt-kpi-profit');
    if (profitNode) {
        profitNode.innerText = profit.toLocaleString('vi-VN') + " đ";
        profitNode.className = profit >= 0 ? "text-lg font-black text-blue-600 mt-1" : "text-lg font-black text-rose-600 mt-1";
    }

    if (document.getElementById('rpt-kpi-occupancy')) document.getElementById('rpt-kpi-occupancy').innerText = occupancyRate + "%";

    renderAdvancedCharts(totalRevenue, totalExpense, vehicleTypeRevenueMap);
    renderTopCarsList(carRevenueMap);
    renderTopCustomersList(customerRevenueMap);
};

function renderAdvancedCharts(revenue, expense, typeMap) {
    const canvas1 = document.getElementById('revenueChart');
    const canvas2 = document.getElementById('statusChart');
    if (!canvas1 || !canvas2 || typeof Chart === 'undefined') return;

    const ctx1 = canvas1.getContext('2d');
    const ctx2 = canvas2.getContext('2d');

    if (revenueChartInstance) revenueChartInstance.destroy();
    if (statusChartInstance) statusChartInstance.destroy();

    revenueChartInstance = new Chart(ctx1, {
        type: 'bar',
        data: {
            labels: ['Tổng Doanh Thu', 'Tổng Chi Phí', 'Lợi Nhuận Ròng'],
            datasets: [{
                label: 'Số tiền (VNĐ)',
                data: [revenue, expense, revenue - expense],
                backgroundColor: ['#10b981', '#f43f5e', '#3b82f6'],
                borderRadius: 8
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: false } }
        }
    });

    statusChartInstance = new Chart(ctx2, {
        type: 'doughnut',
        data: {
            labels: ['Xe Tay Ga', 'Xe Số', 'Xe Côn Tay'],
            datasets: [{
                data: [typeMap['Tay ga'] || 0, typeMap['Xe số'] || 0, typeMap['Côn tay'] || 0],
                backgroundColor: ['#10b981', '#f59e0b', '#8b5cf6']
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { position: 'bottom' } }
        }
    });
}

function renderTopCarsList(carMap) {
    const list = document.getElementById('rpt-top-cars-list');
    if (!list) return;
    list.innerHTML = '';

    const sortedCars = Object.keys(carMap).sort((a, b) => carMap[b] - carMap[a]).slice(0, 5);
    if (sortedCars.length === 0) {
        list.innerHTML = `<p class="text-slate-400 py-3 text-center">Chưa có dữ liệu doanh thu xe trong kỳ này.</p>`;
        return;
    }

    sortedCars.forEach((carId, idx) => {
        const carObj = localCarsData[carId] || {};
        const rev = carMap[carId];
        list.innerHTML += `
            <div class="py-2 flex items-center justify-between">
                <div class="flex items-center gap-2">
                    <span class="w-5 h-5 rounded-full ${idx === 0 ? 'bg-amber-400 text-slate-900' : 'bg-slate-100 text-slate-600'} font-bold text-[10px] flex items-center justify-center">${idx + 1}</span>
                    <div>
                        <b class="text-slate-800 text-xs">${escapeHtml(carId)}</b>
                        <span class="text-[10px] text-slate-400 block">${escapeHtml(carObj.name || '')}</span>
                    </div>
                </div>
                <div class="font-black text-emerald-600 text-xs">${rev.toLocaleString('vi-VN')} đ</div>
            </div>`;
    });
}

function renderTopCustomersList(customerMap) {
    const list = document.getElementById('rpt-top-customers-list');
    if (!list) return;
    list.innerHTML = '';

    const sortedCusts = Object.keys(customerMap).sort((a, b) => customerMap[b].total - customerMap[a].total).slice(0, 5);
    if (sortedCusts.length === 0) {
        list.innerHTML = `<p class="text-slate-400 py-3 text-center">Chưa có dữ liệu khách hàng thuê xe trong kỳ này.</p>`;
        return;
    }

    sortedCusts.forEach((custId, idx) => {
        const item = customerMap[custId];
        list.innerHTML += `
            <div class="py-2 flex items-center justify-between">
                <div class="flex items-center gap-2">
                    <span class="w-5 h-5 rounded-full ${idx === 0 ? 'bg-amber-400 text-slate-900' : 'bg-slate-100 text-slate-600'} font-bold text-[10px] flex items-center justify-center">${idx + 1}</span>
                    <div>
                        <b class="text-slate-800 text-xs">${escapeHtml(item.name)}</b>
                        <span class="text-[10px] text-slate-400 block">CCCD: ${escapeHtml(custId.includes('CHUA_NHAP') ? 'Mới' : custId)} • ${item.count} lần thuê</span>
                    </div>
                </div>
                <div class="font-black text-blue-600 text-xs">${item.total.toLocaleString('vi-VN')} đ</div>
            </div>`;
    });
}

window.exportReportPDF = function() {
    const element = document.getElementById('tab-content-reports');
    if (!element || typeof html2pdf === 'undefined') return;
    const tid = currentTenantId || 'TENANT';
    const opt = {
        margin: 0.3,
        filename: `BaoCao_${tid}_${new Date().toISOString().split('T')[0]}.pdf`,
        image: { type: 'jpeg', quality: 0.98 },
        html2canvas: { scale: 2 },
        jsPDF: { unit: 'in', format: 'a4', orientation: 'portrait' }
    };
    html2pdf().set(opt).from(element).save();
};

// ==========================================
// 5. DASHBOARD ENGINE
// ==========================================
function renderDashboardCounters() {
    let total = 0, available = 0, rented = 0;
    Object.values(localCarsData).forEach(car => {
        total++;
        const st = (car.status || '').toLowerCase();
        if (st === 'available') available++;
        else if (st === 'rented') rented++;
    });

    let monthlyRevenue = 0;
    Object.values(localHistoryData).forEach(hs => {
        monthlyRevenue += Number(hs.final_collected || 0);
    });

    const elTotal = document.getElementById('count-total');
    const elAvail = document.getElementById('count-available');
    const elRent = document.getElementById('count-rented');
    const elRev = document.getElementById('count-monthly-revenue');

    if (elTotal) elTotal.innerText = total;
    if (elAvail) elAvail.innerText = available;
    if (elRent) elRent.innerText = rented;
    if (elRev) elRev.innerText = monthlyRevenue.toLocaleString('vi-VN') + " đ";
}

window.renderTodayReturns = function() {
    const list = document.getElementById('dash-today-returns-list');
    const badge = document.getElementById('dash-return-total-badge');
    if (!list) return;
    list.innerHTML = '';

    const now = new Date();
    const todayDateStr = now.toISOString().split('T')[0];
    let count = 0;

    Object.keys(localBookingsData).forEach(id => {
        const bk = localBookingsData[id];
        if ((bk.status || '').toLowerCase() === 'active' && bk.end_date) {
            const endDate = new Date(bk.end_date);
            const endDateStr = bk.end_date.split('T')[0];

            if (endDateStr <= todayDateStr) {
                count++;
                const phone = localCustomersData[bk.customer_id]?.phone || '--';
                const isOverdue = now > endDate;
                const badgeHTML = isOverdue
                    ? `<span class="inline-flex items-center gap-1 bg-rose-50 text-rose-700 border border-rose-200 font-extrabold px-2 py-0.5 rounded-full text-[10px]"><i class="fa-solid fa-triangle-exclamation"></i> Quá giờ thuê</span>`
                    : `<span class="inline-flex items-center gap-1 bg-emerald-50 text-emerald-700 border border-emerald-200 font-extrabold px-2 py-0.5 rounded-full text-[10px]"><i class="fa-solid fa-clock"></i> Hẹn trả: ${endDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>`;

                list.innerHTML += `
                    <div class="p-3 bg-slate-50 hover:bg-slate-150/50 border border-slate-200/60 rounded-xl transition flex items-center justify-between gap-2">
                        <div class="space-y-1">
                            <div class="flex items-center gap-2">
                                <span class="font-black text-xs px-2 py-0.5 bg-slate-900 text-white rounded-lg font-mono">${escapeHtml(bk.car_id)}</span>
                                ${badgeHTML}
                            </div>
                            <p class="text-xs font-bold text-slate-800">${escapeHtml(bk.customer_name)}</p>
                            <p class="text-[10px] text-slate-400 font-medium">HĐ: <span class="font-mono text-emerald-600">${escapeHtml(id)}</span> • Trả lúc: ${endDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} (${endDate.toLocaleDateString('vi-VN')})</p>
                        </div>
                        <div class="flex items-center gap-1.5">
                            <a href="tel:${escapeHtml(phone)}" class="w-8 h-8 rounded-xl bg-emerald-100 text-emerald-700 hover:bg-emerald-600 hover:text-white flex items-center justify-center text-xs shadow-sm transition" title="Gọi điện cho khách">
                                <i class="fa-solid fa-phone"></i>
                            </a>
                            <button type="button" onclick="openReturnModal('${escapeHtml(id)}')" class="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-[11px] font-bold shadow-sm transition active:scale-95">
                                Nhận xe
                            </button>
                        </div>
                    </div>`;
            }
        }
    });

    if (badge) badge.innerText = `${count} xe`;
    if (list.innerHTML === '') {
        list.innerHTML = `<div class="p-4 text-center text-slate-400 text-xs bg-slate-50 rounded-xl border border-dashed border-slate-200">Không có xe nào cần thu hồi hôm nay</div>`;
    }
};

function renderTodayDispatch() {
    const list = document.getElementById('dash-today-dispatch-list');
    if (!list) return;
    list.innerHTML = '';
    const todayStr = new Date().toISOString().split('T')[0];

    Object.keys(localBookingsData).forEach(id => {
        const bk = localBookingsData[id];
        if ((bk.status || '').toLowerCase() === 'confirmed') {
            const startDateStr = bk.start_date ? bk.start_date.split('T')[0] : '';
            if (startDateStr === todayStr) {
                const startTimeStr = bk.start_date ? new Date(bk.start_date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '--:--';
                const phone = localCustomersData[bk.customer_id]?.phone || bk.customer_phone || '--';

                list.innerHTML += `
                    <div class="py-2.5 flex items-center justify-between text-xs border-b border-slate-50 last:border-none">
                        <div class="space-y-0.5">
                            <div class="flex items-center gap-2">
                                <span class="font-black text-xs px-2 py-0.5 bg-slate-900 text-white rounded-lg font-mono">${escapeHtml(bk.car_id)}</span>
                                <span class="font-bold text-slate-800">${escapeHtml(bk.customer_name)}</span>
                            </div>
                            <p class="text-[10px] text-emerald-600 font-bold flex items-center gap-1">
                                <i class="fa-solid fa-clock"></i> Giờ giao: ${startTimeStr}
                            </p>
                        </div>
                        <div class="flex items-center gap-1.5">
                            <a href="tel:${escapeHtml(phone)}" class="w-8 h-8 rounded-xl bg-emerald-100 text-emerald-700 hover:bg-emerald-600 hover:text-white flex items-center justify-center text-xs shadow-sm transition" title="Gọi điện cho khách">
                                <i class="fa-solid fa-phone"></i>
                            </a>
                            <button type="button" onclick="dispatchCarToCustomer('${escapeHtml(id)}')" class="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-[10px] font-bold shadow-sm transition active:scale-95">
                                Giao xe ngay
                            </button>
                        </div>
                    </div>`;
            }
        }
    });

    if (list.innerHTML === '') {
        list.innerHTML = `<p class="text-xs text-slate-400 py-2 text-center">Không có lịch giao xe mới hôm nay</p>`;
    }
}

// ==========================================
// 6. QUẢN LÝ TẠO ĐƠN & GỢI Ý XE
// ==========================================
function showCarSuggestions() {
    const input = document.getElementById('book-car-search');
    const dropdown = document.getElementById('book-car-dropdown');
    if (!input || !dropdown) return;
    const kw = input.value.trim().toLowerCase();
    dropdown.innerHTML = '';
    let found = false;

    Object.keys(localCarsData).forEach(carId => {
        const car = localCarsData[carId];
        if ((car.status || '').toLowerCase() !== 'available') return;
        if (kw === '' || carId.toLowerCase().includes(kw) || (car.name || '').toLowerCase().includes(kw)) {
            found = true;
            const item = document.createElement('div');
            item.className = "p-2.5 hover:bg-emerald-50 cursor-pointer flex justify-between text-xs border-b border-slate-100";
            item.innerHTML = `<div><b>${escapeHtml(carId)}</b> - ${escapeHtml(car.name || '')}</div><div class="text-emerald-600 font-bold">${Number(car.price_per_day || 0).toLocaleString('vi-VN')}đ</div>`;
            item.addEventListener('mousedown', () => {
                input.value = `${car.name || ''} [${carId}]`;
                document.getElementById('book-selected-car-id').value = carId;
                document.getElementById('book-selected-car-odo').value = car.odometer || 0;
                document.getElementById('book-live-price').value = formatMoneyString((car.price_per_day || 0).toString());
                dropdown.classList.add('hidden');
                calculateLiveTotal();
            });
            dropdown.appendChild(item);
        }
    });

    if (found && document.activeElement === input) dropdown.classList.remove('hidden');
    else dropdown.classList.add('hidden');
}

document.getElementById('book-car-search')?.addEventListener('input', showCarSuggestions);
document.getElementById('book-car-search')?.addEventListener('focus', showCarSuggestions);

function calculateLiveTotal() {
    const carId = document.getElementById('book-selected-car-id')?.value;
    const livePriceInput = document.getElementById('book-live-price');
    const startDateVal = document.getElementById('book-start-date')?.value;
    const endDateVal = document.getElementById('book-end-date')?.value;
    const totalDisplay = document.getElementById('book-total-display');

    if (!carId || !startDateVal || !endDateVal || !livePriceInput?.value) {
        if (totalDisplay) {
            totalDisplay.innerText = "0 đ";
            totalDisplay.setAttribute('data-total-value', '0');
        }
        return;
    }

    const start = new Date(startDateVal);
    const end = new Date(endDateVal);
    let days = Math.ceil(((end.getTime() - start.getTime()) / (1000 * 3600)) / 24);
    if (days <= 0) days = 1;
    const cleanPrice = getRawNumber(livePriceInput.value);
    const total = days * cleanPrice;
    if (totalDisplay) {
        totalDisplay.innerText = `${total.toLocaleString('vi-VN')} đ (${days} ngày)`;
        totalDisplay.setAttribute('data-total-value', total);
    }
}

document.getElementById('book-live-price')?.addEventListener('input', calculateLiveTotal);
document.getElementById('book-start-date')?.addEventListener('change', calculateLiveTotal);
document.getElementById('book-end-date')?.addEventListener('change', calculateLiveTotal);

const bookPhoneInput = document.getElementById('book-customer-phone');
if (bookPhoneInput) {
    bookPhoneInput.addEventListener('input', function() {
        this.value = this.value.replace(/\D/g, '').slice(0, 11);
    });
}

document.getElementById('booking-form')?.addEventListener('submit', function(e) {
    e.preventDefault();
    const tid = getTenantIdOrThrow();
    const carId = document.getElementById('book-selected-car-id')?.value || '';
    const startOdo = Number(document.getElementById('book-selected-car-odo')?.value) || 0;
    const phone = document.getElementById('book-customer-phone').value.trim();
    const name = document.getElementById('book-customer-name').value.trim();

    if (!carId) {
        alert("Vui lòng gõ biển số hoặc tên xe và chọn xe khả dụng từ danh sách gợi ý!");
        return;
    }
    if (phone.length < 10) {
        alert('⚠️ Số điện thoại khách hàng phải có ít nhất 10 chữ số!');
        bookPhoneInput?.focus();
        return;
    }

    let custId = document.getElementById('book-customer-id').value.trim().toUpperCase();
    if (!custId) custId = "CHUA_NHAP_CCCD_" + phone;

    const bookingId = "HD" + Date.now().toString().slice(-8);
    const totalVal = Number(document.getElementById('book-total-display').getAttribute('data-total-value')) || 0;
    const depositAmt = getRawNumber(document.getElementById('book-deposit').value);
    const depositMethod = document.getElementById('book-deposit-method')?.value || 'CASH';

    const updates = {};
    updates[tPath(`bookings/${bookingId}`, tid)] = {
        car_id: carId,
        customer_id: custId,
        customer_name: name,
        start_date: document.getElementById('book-start-date').value,
        end_date: document.getElementById('book-end-date').value,
        status: "confirmed",
        deposit_amount: depositAmt,
        deposit_method: depositMethod,
        total_amount: totalVal,
        start_odometer: startOdo,
        end_odometer: 0
    };
    updates[tPath(`customers/${custId}`, tid)] = {
        ...(localCustomersData[custId] || {}),
        fullname: name,
        phone: phone,
        cccd_number: custId,
        is_blacklist: localCustomersData[custId]?.is_blacklist || false,
        total_debt: localCustomersData[custId]?.total_debt || 0
    };

    if (depositAmt > 0) {
        const cashflowId = "CF" + Date.now();
        updates[tPath(`cashflow/${cashflowId}`, tid)] = {
            type: "INCOME",
            amount: depositAmt,
            method: depositMethod,
            note: `Thu tiền đặt cọc giữ xe HĐ ${bookingId} (${name})`,
            created_at: new Date().toISOString()
        };
    }

    update(ref(db), updates).then(() => {
        recordAuditLog("CREATE", bookingId, `Tạo mới đơn thuê xe ${carId} cho khách ${name}. Cọc: ${depositAmt.toLocaleString('vi-VN')} đ`);

        const tgMsg = `🛵 <b>ĐƠN THUÊ XE MỚI [${bookingId}] (${tid})</b>\n👤 Khách: <b>${escapeHtml(name)}</b> (${escapeHtml(phone)})\n🛵 Xe: <b>${escapeHtml(carId)}</b>\n💰 Tổng tiền: <b>${totalVal.toLocaleString('vi-VN')} đ</b>\n💵 Đã cọc: <b>${depositAmt.toLocaleString('vi-VN')} đ</b>`;
        if (localSettingsData.notify_booking !== false) sendTelegramNotification(tgMsg);

        alert(`Tạo đơn giữ xe ${bookingId} thành công! Đã tự động lập phiếu thu cọc.`);
        closeBookingModal();
    }).catch(err => alert("Lỗi lưu đơn: " + err.message));
});

// ==========================================
// 7. QUẢN LÝ XE & SỬA XE
// ==========================================
function renderCarCards() {
    const container = document.getElementById('car-card-container');
    if (!container) return;
    container.innerHTML = '';
    const keyword = document.getElementById('car-search-input')?.value.trim().toLowerCase() || '';

    Object.keys(localCarsData).forEach(carId => {
        const car = localCarsData[carId];
        if (keyword !== '' && !carId.toLowerCase().includes(keyword) && !(car.name || '').toLowerCase().includes(keyword)) return;

        const st = (car.status || '').toLowerCase();
        let statusBadge = '';
        let maintBtn = '';

        if (st === 'available') {
            statusBadge = '<span class="bg-emerald-50 text-emerald-700 text-[10px] font-bold px-2 py-0.5 rounded-full border border-emerald-100">🟢 Sẵn sàng</span>';
            maintBtn = `<button type="button" onclick="window.toggleMaintenance('${escapeHtml(carId)}', 'available')" class="text-[10px] text-rose-600 hover:bg-rose-50 border border-rose-200 font-bold px-2 py-1 rounded-lg transition flex items-center gap-1"><i class="fa-solid fa-wrench"></i> Bảo dưỡng</button>`;
        } else if (st === 'rented') {
            statusBadge = '<span class="bg-amber-50 text-amber-700 text-[10px] font-bold px-2 py-0.5 rounded-full border border-amber-100">🟠 Đang thuê</span>';
            maintBtn = `<button type="button" disabled class="text-[10px] text-slate-300 border border-slate-100 font-bold px-2 py-1 rounded-lg cursor-not-allowed flex items-center gap-1"><i class="fa-solid fa-ban"></i> Bảo dưỡng</button>`;
        } else {
            statusBadge = '<span class="bg-rose-50 text-rose-700 text-[10px] font-bold px-2 py-0.5 rounded-full border border-rose-100">🔴 Bảo dưỡng</span>';
            maintBtn = `<button type="button" onclick="window.toggleMaintenance('${escapeHtml(carId)}', 'maintenance')" class="text-[10px] bg-rose-600 text-white font-bold px-2 py-1 rounded-lg transition shadow-sm flex items-center gap-1"><i class="fa-solid fa-lock-open"></i> Mở khóa</button>`;
        }

        container.innerHTML += `
            <div class="bg-white p-3.5 rounded-2xl border border-slate-100 shadow-sm flex items-center justify-between">
                <div class="space-y-1">
                    <div class="flex items-center gap-2">
                        <span class="font-black text-sm text-slate-900">${escapeHtml(carId)}</span>
                        ${statusBadge}
                    </div>
                    <p class="text-xs font-semibold text-slate-600">${escapeHtml(car.name || '')} (${escapeHtml(car.type || 'Tay ga')})</p>
                    <p class="text-[10px] text-slate-400">Odo: ${Number(car.odometer || 0).toLocaleString('vi-VN')} km | Xăng: ${Number(car.fuel ?? 80)}%</p>
                </div>
                <div class="text-right space-y-1.5 flex flex-col items-end">
                    <div class="text-xs font-black text-emerald-600">${Number(car.price_per_day || 0).toLocaleString('vi-VN')} đ/ngày</div>
                    <div class="flex items-center gap-1.5">
                        ${maintBtn}
                        <button type="button" onclick="window.editCarData('${escapeHtml(carId)}')" class="text-[10px] text-slate-700 font-bold bg-slate-100 hover:bg-slate-200 px-2.5 py-1 rounded-lg transition">Sửa</button>
                        <button type="button" onclick="window.openCarQrModal('${escapeHtml(carId)}')" class="text-[10px] text-blue-600 bg-blue-50 hover:bg-blue-100 font-bold px-2 py-1 rounded-lg transition" title="Xuất mã QR dán xe">
                            <i class="fa-solid fa-qrcode mr-1"></i> QR
                        </button>
                        <button type="button" onclick="window.deleteCarData('${escapeHtml(carId)}')" class="text-[10px] text-rose-600 font-bold bg-rose-50 hover:bg-rose-100 px-2 py-1 rounded-lg transition" title="Xóa xe"><i class="fa-solid fa-trash"></i></button>
                    </div>
                </div>
            </div>`;
    });
}

window.toggleMaintenance = function(carId, currentStatus) {
    const nextStatus = currentStatus === 'maintenance' ? 'available' : 'maintenance';
    const msg = currentStatus === 'maintenance'
        ? `Mở khóa xe ${carId} đưa về trạng thái sẵn sàng?`
        : `Khóa xe ${carId} để tiến hành bảo dưỡng?`;

    if (confirm(msg)) {
        update(tRef(`cars/${carId}`), { status: nextStatus }).then(() => {
            recordAuditLog("UPDATE", carId, `Đổi trạng thái xe ${carId}: ${currentStatus} -> ${nextStatus}`);
            alert(nextStatus === 'maintenance' ? `Đã khóa xe ${carId} bảo dưỡng!` : `Đã mở khóa xe ${carId}!`);
        });
    }
};

window.deleteCarData = function(carId) {
    if (!canManageSensitiveRecords()) {
        alert("Chỉ tài khoản Admin hoặc Quản lý mới có quyền xóa xe khỏi hệ thống!");
        return;
    }

    const car = localCarsData[carId];
    if (!car) return;

    if (car.status === 'rented') {
        alert("Không thể xóa xe đang được thuê trong hợp đồng hoạt động!");
        return;
    }

    const reason = prompt(`XÁC NHẬN XÓA XE ${carId}\nNhập lý do xóa xe này khỏi bến bãi:`);
    if (reason !== null && reason.trim() !== "") {
        remove(tRef(`cars/${carId}`)).then(() => {
            recordAuditLog("DELETE", carId, `Xóa xe ${carId} (${car.name || ''}). Lý do: ${reason}`);
            alert(`Đã xóa xe ${carId} thành công khỏi hệ thống!`);
        }).catch(err => {
            alert("Lỗi khi xóa xe: " + err.message);
        });
    }
};

window.editCarData = function(carId) {
    const car = localCarsData[carId];
    if (!car) return;

    const carIdNode = document.getElementById('car-id');
    if (carIdNode) {
        carIdNode.value = carId;
        carIdNode.readOnly = true;
    }

    document.getElementById('car-name').value = car.name || '';
    if (document.getElementById('car-brand')) document.getElementById('car-brand').value = car.brand || '';
    if (document.getElementById('car-type')) document.getElementById('car-type').value = car.type || 'Tay ga';
    if (document.getElementById('car-price-hour')) document.getElementById('car-price-hour').value = formatMoneyString((car.price_per_hour || 30000).toString());
    document.getElementById('car-price').value = formatMoneyString((car.price_per_day || 0).toString());
    if (document.getElementById('car-price-week')) document.getElementById('car-price-week').value = formatMoneyString((car.price_per_week || 90000).toString());
    if (document.getElementById('car-price-month')) document.getElementById('car-price-month').value = formatMoneyString((car.price_per_month || 3000000).toString());
    document.getElementById('car-odometer').value = car.odometer || 0;
    document.getElementById('car-fuel').value = car.fuel ?? 80;
    if (document.getElementById('car-frame-num')) document.getElementById('car-frame-num').value = car.frame_number || '';
    if (document.getElementById('car-engine-num')) document.getElementById('car-engine-num').value = car.engine_number || '';
    if (document.getElementById('car-insurance')) document.getElementById('car-insurance').value = car.insurance_expired_at || '';

    const modalTitle = document.getElementById('modal-title');
    if (modalTitle) modalTitle.innerText = "Sửa Thông Tin Xe: " + carId;

    document.getElementById('car-modal')?.classList.remove('hidden');
};

document.getElementById('car-form')?.addEventListener('submit', function(e) {
    e.preventDefault();
    const carId = document.getElementById('car-id').value.trim().toUpperCase();
    const existed = !!localCarsData[carId];
    const carData = {
        ...(localCarsData[carId] || {}),
        name: document.getElementById('car-name').value,
        brand: document.getElementById('car-brand').value,
        type: document.getElementById('car-type').value,
        price_per_hour: getRawNumber(document.getElementById('car-price-hour').value),
        price_per_day: getRawNumber(document.getElementById('car-price').value),
        price_per_week: getRawNumber(document.getElementById('car-price-week').value),
        price_per_month: getRawNumber(document.getElementById('car-price-month').value),
        odometer: Number(document.getElementById('car-odometer').value),
        fuel: Number(document.getElementById('car-fuel').value),
        frame_number: document.getElementById('car-frame-num').value,
        engine_number: document.getElementById('car-engine-num').value,
        insurance_expired_at: document.getElementById('car-insurance').value,
        status: localCarsData[carId]?.status || 'available'
    };

    set(tRef(`cars/${carId}`), carData).then(() => {
        recordAuditLog(existed ? "UPDATE" : "CREATE", carId, `${existed ? 'Cập nhật' : 'Thêm mới'} xe ${carId} (${carData.name})`);
        alert("Lưu thông tin xe thành công!");
        closeCarModal();
    });
});

// ==========================================
// 8. SỔ QUỸ THU CHI & PHÂN QUYỀN SỬA/XÓA PHIẾU
// ==========================================
window.openCashflowModal = function() {
    document.getElementById('cashflow-form')?.reset();
    document.getElementById('cf-edit-id').value = '';
    const modalTitle = document.getElementById('cashflow-modal-title');
    if (modalTitle) modalTitle.innerText = "Tạo Phiếu Thu / Chi Mới";
    document.getElementById('cashflow-modal')?.classList.remove('hidden');
};

window.closeCashflowModal = () => document.getElementById('cashflow-modal')?.classList.add('hidden');

window.editCashflowData = function(id) {
    if (!canManageSensitiveRecords()) {
        alert("Chỉ tài khoản Admin hoặc Quản lý mới có quyền chỉnh sửa phiếu thu/chi!");
        return;
    }

    const cf = localCashflowData[id];
    if (!cf) return;

    document.getElementById('cf-edit-id').value = id;
    document.getElementById('cf-type').value = cf.type || 'INCOME';
    document.getElementById('cf-amount').value = formatMoneyString((cf.amount || 0).toString());
    document.getElementById('cf-method').value = cf.method || 'CASH';
    document.getElementById('cf-note').value = cf.note || '';

    const modalTitle = document.getElementById('cashflow-modal-title');
    if (modalTitle) modalTitle.innerText = "Chỉnh Sửa Phiếu: " + id;

    document.getElementById('cashflow-modal')?.classList.remove('hidden');
};

window.deleteCashflowData = function(id) {
    if (!canManageSensitiveRecords()) {
        alert("Chỉ tài khoản Admin hoặc Quản lý mới có quyền xóa phiếu thu/chi!");
        return;
    }

    const cf = localCashflowData[id];
    if (!cf) return;

    const reason = prompt(`XÁC NHẬN XÓA PHIẾU ${id}\nNhập lý do xóa phiếu (Số tiền: ${Number(cf.amount).toLocaleString('vi-VN')} đ):`);
    if (reason !== null && reason.trim() !== "") {
        remove(tRef(`cashflow/${id}`)).then(() => {
            recordAuditLog("DELETE", id, `Xóa phiếu ${cf.type === 'INCOME' ? 'Thu' : 'Chi'} (${Number(cf.amount).toLocaleString('vi-VN')} đ). Lý do: ${reason}`);
            alert(`Đã xóa phiếu ${id} và ghi nhật ký kiểm tra!`);
        });
    }
};

document.getElementById('cashflow-form')?.addEventListener('submit', function(e) {
    e.preventDefault();
    const editId = document.getElementById('cf-edit-id').value;
    const isEdit = !!editId;
    const id = isEdit ? editId : ("CF" + Date.now());
    const amount = getRawNumber(document.getElementById('cf-amount').value);
    const note = document.getElementById('cf-note').value.trim();

    const data = {
        type: document.getElementById('cf-type').value,
        amount: amount,
        method: document.getElementById('cf-method').value,
        note: note,
        created_at: isEdit ? (localCashflowData[editId]?.created_at || new Date().toISOString()) : new Date().toISOString(),
        updated_at: new Date().toISOString()
    };

    set(tRef(`cashflow/${id}`), data).then(() => {
        const actionType = isEdit ? "UPDATE" : "CREATE";
        const detailMsg = `${isEdit ? 'Cập nhật' : 'Tạo mới'} phiếu ${data.type === 'INCOME' ? 'Thu' : 'Chi'} ${amount.toLocaleString('vi-VN')} đ. Nội dung: ${note}`;
        recordAuditLog(actionType, id, detailMsg);

        alert("Lưu phiếu thu/chi thành công!");
        closeCashflowModal();
    });
});

function renderFinanceList() {
    const list = document.getElementById('finance-history-list');
    if (!list) return;
    list.innerHTML = '';

    const keyword = document.getElementById('cf-filter-keyword')?.value.trim().toLowerCase() || '';
    const filterType = document.getElementById('cf-filter-type')?.value || 'ALL';
    const filterMethod = document.getElementById('cf-filter-method')?.value || 'ALL';
    const dateFrom = document.getElementById('cf-filter-date-from')?.value || '';
    const dateTo = document.getElementById('cf-filter-date-to')?.value || '';

    const canEditDelete = canManageSensitiveRecords();

    let totalFilteredIncome = 0;
    let totalFilteredExpense = 0;

    Object.keys(localCashflowData).reverse().forEach(id => {
        const cf = localCashflowData[id];
        const isIncome = cf.type === 'INCOME';
        const createdDateStr = cf.created_at ? cf.created_at.split('T')[0] : '';

        const matchKeyword = !keyword ||
            id.toLowerCase().includes(keyword) ||
            (cf.note || '').toLowerCase().includes(keyword);

        const matchType = (filterType === 'ALL') || (cf.type === filterType);
        const matchMethod = (filterMethod === 'ALL') || (cf.method === filterMethod);
        const matchDate = (!dateFrom || createdDateStr >= dateFrom) &&
            (!dateTo || createdDateStr <= dateTo);

        if (matchKeyword && matchType && matchMethod && matchDate) {
            const amt = Number(cf.amount || 0);
            if (isIncome) totalFilteredIncome += amt;
            else totalFilteredExpense += amt;

            const methodBadge = cf.method === 'BANK'
                ? '<span class="bg-blue-50 text-blue-600 font-bold px-1.5 py-0.5 rounded text-[9px]">Chuyển khoản</span>'
                : '<span class="bg-amber-50 text-amber-700 font-bold px-1.5 py-0.5 rounded text-[9px]">Tiền mặt</span>';

            const editDeleteBtns = canEditDelete ? `
                <div class="flex items-center gap-1 ml-2">
                    <button type="button" onclick="editCashflowData('${escapeHtml(id)}')" class="text-slate-400 hover:text-emerald-600 w-6 h-6 rounded flex items-center justify-center text-xs" title="Sửa phiếu"><i class="fa-solid fa-pen"></i></button>
                    <button type="button" onclick="deleteCashflowData('${escapeHtml(id)}')" class="text-slate-400 hover:text-rose-600 w-6 h-6 rounded flex items-center justify-center text-xs" title="Xóa phiếu"><i class="fa-solid fa-trash"></i></button>
                </div>` : '';

            list.innerHTML += `
                <div class="p-3 bg-white border border-slate-100 rounded-2xl shadow-sm flex justify-between items-center">
                    <div class="space-y-0.5">
                        <div class="flex items-center gap-1.5">
                            <span class="font-bold text-slate-800 text-xs">${escapeHtml(cf.note || 'Không ghi chú')}</span>
                            ${methodBadge}
                        </div>
                        <p class="text-[10px] text-slate-400 font-mono">${escapeHtml(id)} • ${new Date(cf.created_at).toLocaleString('vi-VN')}</p>
                    </div>
                    <div class="flex items-center">
                        <div class="font-black text-xs ${isIncome ? 'text-emerald-600' : 'text-rose-600'}">
                            ${isIncome ? '+' : '-'}${amt.toLocaleString('vi-VN')} đ
                        </div>
                        ${editDeleteBtns}
                    </div>
                </div>`;
        }
    });

    const incomeNode = document.getElementById('cf-summary-income');
    const expenseNode = document.getElementById('cf-summary-expense');
    if (incomeNode) incomeNode.innerText = totalFilteredIncome.toLocaleString('vi-VN') + " đ";
    if (expenseNode) expenseNode.innerText = totalFilteredExpense.toLocaleString('vi-VN') + " đ";

    if (list.innerHTML === '') {
        list.innerHTML = `<div class="p-6 text-center text-slate-400 text-xs">Không tìm thấy phiếu thu/chi nào phù hợp với bộ lọc.</div>`;
    }
}

['cf-filter-keyword', 'cf-filter-type', 'cf-filter-method', 'cf-filter-date-from', 'cf-filter-date-to'].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
        el.addEventListener('input', renderFinanceList);
        el.addEventListener('change', renderFinanceList);
    }
});

// ==========================================
// 9. CÀI ĐẶT & TELEGRAM BOT
// ==========================================
function applySettingsToUI() {
    if (!localSettingsData) return;
    if (document.getElementById('set-oil-interval')) document.getElementById('set-oil-interval').value = localSettingsData.oil_interval || 2000;
    if (document.getElementById('set-oil-warning-before')) document.getElementById('set-oil-warning-before').value = localSettingsData.oil_warning_before || 300;
    if (document.getElementById('set-gear-oil-interval')) document.getElementById('set-gear-oil-interval').value = localSettingsData.gear_oil_interval || 6000;
    if (document.getElementById('set-insurance-warning-days')) document.getElementById('set-insurance-warning-days').value = localSettingsData.insurance_warning_days || 15;

    if (document.getElementById('set-telegram-token')) document.getElementById('set-telegram-token').value = localSettingsData.telegram_token || '';
    if (document.getElementById('set-telegram-chatid')) document.getElementById('set-telegram-chatid').value = localSettingsData.telegram_chat_id || '';

    if (document.getElementById('set-fuel-surcharge-rate')) document.getElementById('set-fuel-surcharge-rate').value = formatMoneyString((localSettingsData.fuel_surcharge_rate || 20000).toString());
    if (document.getElementById('set-km-surcharge-rate')) document.getElementById('set-km-surcharge-rate').value = formatMoneyString((localSettingsData.km_surcharge_rate || 3000).toString());

    if (document.getElementById('set-notify-booking')) document.getElementById('set-notify-booking').checked = localSettingsData.notify_booking !== false;
    if (document.getElementById('set-notify-dispatch')) document.getElementById('set-notify-dispatch').checked = localSettingsData.notify_dispatch !== false;
    if (document.getElementById('set-notify-return')) document.getElementById('set-notify-return').checked = localSettingsData.notify_return !== false;
    if (document.getElementById('set-notify-overdue')) document.getElementById('set-notify-overdue').checked = localSettingsData.notify_overdue !== false;
}

document.getElementById('settings-form')?.addEventListener('submit', function(e) {
    e.preventDefault();
    const settingsData = {
        oil_interval: Number(document.getElementById('set-oil-interval').value),
        oil_warning_before: Number(document.getElementById('set-oil-warning-before').value),
        gear_oil_interval: Number(document.getElementById('set-gear-oil-interval').value),
        insurance_warning_days: Number(document.getElementById('set-insurance-warning-days').value),

        telegram_token: document.getElementById('set-telegram-token').value.trim(),
        telegram_chat_id: document.getElementById('set-telegram-chatid').value.trim(),

        fuel_surcharge_rate: getRawNumber(document.getElementById('set-fuel-surcharge-rate').value),
        km_surcharge_rate: getRawNumber(document.getElementById('set-km-surcharge-rate').value),

        notify_booking: document.getElementById('set-notify-booking').checked,
        notify_dispatch: document.getElementById('set-notify-dispatch').checked,
        notify_return: document.getElementById('set-notify-return').checked,
        notify_overdue: document.getElementById('set-notify-overdue').checked,
        updated_at: new Date().toISOString()
    };

    set(tRef('settings'), settingsData).then(() => {
        recordAuditLog("UPDATE", "SETTINGS", "Cập nhật cấu hình hệ thống");
        alert("Đã cập nhật toàn bộ cấu hình hệ thống thành công!");
    });
});

window.sendTelegramNotification = function(messageText) {
    const token = localSettingsData.telegram_token || document.getElementById('set-telegram-token')?.value.trim();
    const chatId = localSettingsData.telegram_chat_id || document.getElementById('set-telegram-chatid')?.value.trim();
    if (!token || !chatId) return;

    fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text: messageText, parse_mode: 'HTML' })
    }).catch(err => console.error("Lỗi gửi Telegram Bot:", err));
};

window.testTelegramBot = function() {
    const token = document.getElementById('set-telegram-token').value.trim();
    const chatId = document.getElementById('set-telegram-chatid').value.trim();

    if (!token || !chatId) {
        alert("Vui lòng nhập đầy đủ Telegram Bot Token và Chat ID!");
        return;
    }

    const testMsg = `🛵 <b>MOTORENT SYSTEM - TEST BOT</b>\n\n✅ Kết nối Telegram Bot thành công lúc: ${new Date().toLocaleString('vi-VN')}`;
    fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text: testMsg, parse_mode: 'HTML' })
    })
        .then(res => res.json())
        .then(data => {
            if (data.ok) alert("Đã gửi tin nhắn thử nghiệm thành công! Vui lòng kiểm tra Telegram.");
            else alert("Lỗi kết nối Telegram: " + (data.description || "Sai Token/Chat ID"));
        })
        .catch(err => alert("Không thể kết nối Telegram API: " + err.message));
};

// ==========================================
// 10. ĐƠN THUÊ XE, CHỈNH SỬA & ĐỔI XE
// ==========================================
function renderBookingCards() {
    const container = document.getElementById('booking-card-container');
    const dashList = document.getElementById('dash-recent-bookings-list');
    if (container) container.innerHTML = '';
    if (dashList) dashList.innerHTML = '';

    Object.keys(localBookingsData).forEach(id => {
        const bk = localBookingsData[id];
        const st = (bk.status || '').toLowerCase();
        let badge = '', actionBtn = '';

        if (st === 'confirmed') {
            badge = '<span class="bg-amber-100 text-amber-800 text-[10px] font-bold px-2 py-0.5 rounded-full">Chờ lấy xe</span>';
            actionBtn = `<button type="button" onclick="dispatchCarToCustomer('${escapeHtml(id)}')" class="bg-emerald-600 text-white text-[11px] font-bold px-3 py-1.5 rounded-xl shadow-sm active:scale-95 transition">Giao xe</button>`;
        } else if (st === 'active') {
            badge = '<span class="bg-emerald-100 text-emerald-800 text-[10px] font-bold px-2 py-0.5 rounded-full">Đang chạy</span>';
            actionBtn = `
                <div class="flex items-center gap-1.5">
                    <button type="button" onclick="openChangeCarModal('${escapeHtml(id)}')" class="w-9 h-9 bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 rounded-xl flex items-center justify-center text-xs shadow-sm transition active:scale-95" title="Đổi xe giữa chừng / Sự cố">
                        <i class="fa-solid fa-right-left"></i>
                    </button>
                    <button type="button" onclick="openReturnModal('${escapeHtml(id)}')" class="bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-bold px-3.5 py-2 rounded-xl shadow-sm active:scale-95 transition">Nhận xe</button>
                </div>`;
        }

        if (container) {
            container.innerHTML += `
                <div class="bg-white p-3.5 rounded-2xl border border-slate-100 shadow-sm space-y-2">
                    <div class="flex items-center justify-between border-b border-slate-50 pb-2">
                        <div class="flex items-center gap-2">
                            <span class="font-mono font-bold text-xs text-emerald-600">${escapeHtml(id)}</span>
                            ${badge}
                        </div>
                        <div class="flex items-center gap-1">
                            <button type="button" onclick="editBookingData('${escapeHtml(id)}')" class="text-slate-500 hover:text-emerald-600 w-7 h-7 bg-slate-50 rounded-lg flex items-center justify-center text-xs" title="Sửa đơn"><i class="fa-solid fa-pen"></i></button>
                            <button type="button" onclick="deleteBookingData('${escapeHtml(id)}', '${escapeHtml(bk.car_id)}')" class="text-rose-500 hover:bg-rose-50 w-7 h-7 rounded-lg flex items-center justify-center text-xs" title="Hủy / Xóa đơn"><i class="fa-solid fa-trash"></i></button>
                        </div>
                    </div>

                    <div class="flex justify-between items-center">
                        <div class="space-y-0.5">
                            <h4 class="font-bold text-xs text-slate-900">${escapeHtml(bk.customer_name)}</h4>
                            <p class="text-[11px] font-bold text-slate-700">Xe: <span class="text-emerald-600">${escapeHtml(bk.car_id)}</span></p>
                            <p class="text-[10px] text-slate-400">Tiền thuê: ${Number(bk.total_amount || 0).toLocaleString('vi-VN')} đ | Cọc: ${Number(bk.deposit_amount || 0).toLocaleString('vi-VN')} đ</p>
                        </div>
                        <div>${actionBtn}</div>
                    </div>
                </div>`;
        }

        if (dashList) {
            dashList.innerHTML += `
                <div class="py-2 flex items-center justify-between text-xs">
                    <div>
                        <span class="font-mono font-bold text-emerald-600 mr-2">${escapeHtml(id)}</span>
                        <span class="font-semibold text-slate-800">${escapeHtml(bk.customer_name)}</span>
                    </div>
                    <div class="font-bold text-slate-900">${escapeHtml(bk.car_id)}</div>
                </div>`;
        }
    });

    if (container && container.innerHTML === '') {
        container.innerHTML = `<div class="p-6 text-center text-slate-400 text-xs">Chưa có đơn thuê xe nào. Bấm <b>"+ Tạo đơn"</b> để bắt đầu.</div>`;
    }
}

window.editBookingData = function(bookingId) {
    const bk = localBookingsData[bookingId];
    if (!bk) return;

    document.getElementById('edit-booking-id').value = bookingId;
    document.getElementById('edit-booking-id-title').innerText = "Mã HD: " + bookingId;
    document.getElementById('edit-book-customer-name').value = bk.customer_name || '';
    document.getElementById('edit-book-deposit').value = formatMoneyString((bk.deposit_amount || 0).toString());
    document.getElementById('edit-book-total').value = formatMoneyString((bk.total_amount || 0).toString());
    document.getElementById('edit-book-start-date').value = bk.start_date || '';
    document.getElementById('edit-book-end-date').value = bk.end_date || '';

    const currentLabel = document.getElementById('edit-car-current-label');
    const hiddenCarId = document.getElementById('edit-book-selected-car-id');
    const dropdownContainer = document.getElementById('edit-car-dropdown-container');
    const filterInput = document.getElementById('edit-car-filter-input');
    const searchInput = document.getElementById('edit-book-car-search');

    if (hiddenCarId) hiddenCarId.value = bk.car_id || '';
    if (searchInput) searchInput.value = `${bk.car_id} - ${localCarsData[bk.car_id]?.name || ''}`;
    if (dropdownContainer) dropdownContainer.classList.add('hidden');
    if (filterInput) filterInput.value = '';

    const currentCar = localCarsData[bk.car_id];
    if (currentLabel) {
        currentLabel.innerText = `${bk.car_id} - ${currentCar ? (currentCar.name || '') : ''} (Xe hiện tại)`;
    }

    renderCarSelectOptions(bk.car_id);
    document.getElementById('edit-booking-modal')?.classList.remove('hidden');
};

window.toggleEditCarDropdown = function() {
    const dropdownContainer = document.getElementById('edit-car-dropdown-container');
    if (dropdownContainer) {
        dropdownContainer.classList.toggle('hidden');
        if (!dropdownContainer.classList.contains('hidden')) {
            document.getElementById('edit-car-filter-input')?.focus();
        }
    }
};

function renderCarSelectOptions(currentCarId, keyword = '') {
    const selectBox = document.getElementById('edit-book-car-select');
    const hiddenCarId = document.getElementById('edit-book-selected-car-id');
    const currentLabel = document.getElementById('edit-car-current-label');
    const dropdownContainer = document.getElementById('edit-car-dropdown-container');

    if (!selectBox) return;
    selectBox.innerHTML = '';
    let matchedCount = 0;

    Object.keys(localCarsData).forEach(carId => {
        const car = localCarsData[carId];
        const displayStr = `${carId} - ${car.name || ''} (${car.status === 'available' ? 'Sẵn sàng' : 'Đang thuê'})`;

        if (keyword === '' || carId.toLowerCase().includes(keyword) || (car.name || '').toLowerCase().includes(keyword)) {
            matchedCount++;
            const opt = document.createElement('option');
            opt.value = carId;
            opt.innerText = displayStr;
            if (carId === (hiddenCarId?.value || currentCarId)) {
                opt.selected = true;
            }
            selectBox.appendChild(opt);
        }
    });

    if (matchedCount === 0) {
        const opt = document.createElement('option');
        opt.value = "";
        opt.innerText = "-- Không tìm thấy xe phù hợp --";
        selectBox.appendChild(opt);
    }

    selectBox.onchange = function() {
        if (this.value && hiddenCarId) {
            hiddenCarId.value = this.value;
            const selectedCar = localCarsData[this.value];
            if (currentLabel) {
                currentLabel.innerText = `${this.value} - ${selectedCar ? (selectedCar.name || '') : ''}`;
            }
            if (dropdownContainer) dropdownContainer.classList.add('hidden');
        }
    };
}

document.getElementById('edit-car-filter-input')?.addEventListener('input', function() {
    const kw = this.value.toLowerCase().trim();
    const hiddenCarId = document.getElementById('edit-book-selected-car-id')?.value;
    renderCarSelectOptions(hiddenCarId, kw);
});

document.addEventListener('click', function(e) {
    const displayBox = document.getElementById('edit-car-display-box');
    const dropdownContainer = document.getElementById('edit-car-dropdown-container');
    if (displayBox && dropdownContainer && !displayBox.contains(e.target) && !dropdownContainer.contains(e.target)) {
        dropdownContainer.classList.add('hidden');
    }

    const editCarSearchInput = document.getElementById('edit-book-car-search');
    const editCarDropdown = document.getElementById('edit-book-car-dropdown');
    if (editCarSearchInput && editCarDropdown && !editCarSearchInput.contains(e.target) && !editCarDropdown.contains(e.target)) {
        editCarDropdown.classList.add('hidden');
        editCarDropdown.style.display = 'none';
    }
});

window.showEditCarSuggestions = function() {
    const editCarSearchInput = document.getElementById('edit-book-car-search');
    const editCarDropdown = document.getElementById('edit-book-car-dropdown');
    if (!editCarSearchInput || !editCarDropdown) return;

    const keyword = editCarSearchInput.value.toLowerCase().trim();
    const cleanKeyword = keyword.includes(' - ') ? '' : keyword;
    editCarDropdown.innerHTML = '';
    let found = false;

    if (Object.keys(localCarsData).length === 0) {
        editCarDropdown.innerHTML = `<div class="p-2.5 text-slate-400 text-xs italic">Đang tải dữ liệu xe...</div>`;
        editCarDropdown.classList.remove('hidden');
        editCarDropdown.style.display = 'block';
        return;
    }

    Object.keys(localCarsData).forEach(carId => {
        const car = localCarsData[carId];
        if (cleanKeyword === '' || carId.toLowerCase().includes(cleanKeyword) || (car.name || '').toLowerCase().includes(keyword)) {
            found = true;
            const item = document.createElement('div');
            item.className = "p-2.5 hover:bg-emerald-50 cursor-pointer flex justify-between items-center text-xs border-b border-slate-100 bg-white";
            item.innerHTML = `
                <div>
                    <b class="text-slate-900">${escapeHtml(carId)}</b> - <span class="text-slate-600">${escapeHtml(car.name || '')}</span>
                </div>
                <span class="text-[10px] px-2 py-0.5 rounded font-bold ${car.status === 'available' ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}">
                    ${car.status === 'available' ? 'Sẵn sàng' : 'Đang thuê'}
                </span>`;

            item.addEventListener('click', function(e) {
                e.stopPropagation();
                editCarSearchInput.value = `${carId} - ${car.name || ''}`;
                document.getElementById('edit-book-selected-car-id').value = carId;
                editCarDropdown.classList.add('hidden');
                editCarDropdown.style.display = 'none';
            });

            editCarDropdown.appendChild(item);
        }
    });

    if (found) {
        editCarDropdown.classList.remove('hidden');
        editCarDropdown.style.display = 'block';
    } else {
        editCarDropdown.innerHTML = `<div class="p-2.5 text-slate-400 text-xs italic">Không tìm thấy xe phù hợp</div>`;
        editCarDropdown.classList.remove('hidden');
        editCarDropdown.style.display = 'block';
    }
};

const targetEditInput = document.getElementById('edit-book-car-search');
if (targetEditInput) {
    targetEditInput.addEventListener('input', window.showEditCarSuggestions);
    targetEditInput.addEventListener('focus', window.showEditCarSuggestions);
    targetEditInput.addEventListener('click', function(e) {
        e.stopPropagation();
        window.showEditCarSuggestions();
    });
}

window.closeEditBookingModal = function() {
    const editCarDropdown = document.getElementById('edit-book-car-dropdown');
    if (editCarDropdown) {
        editCarDropdown.classList.add('hidden');
        editCarDropdown.style.display = 'none';
    }
    document.getElementById('edit-booking-modal')?.classList.add('hidden');
};

document.getElementById('edit-booking-form')?.addEventListener('submit', function(e) {
    e.preventDefault();
    if (isEditingBookingSubmitBusy) return;

    const tid = getTenantIdOrThrow();
    const id = document.getElementById('edit-booking-id').value;
    const newCarId = document.getElementById('edit-book-selected-car-id').value;
    if (!id || !localBookingsData[id]) {
        alert("Không tìm thấy thông tin hợp đồng cần cập nhật!");
        return;
    }

    isEditingBookingSubmitBusy = true;
    const oldBooking = localBookingsData[id];
    const oldCarId = oldBooking.car_id;

    const updatedFields = {
        customer_name: document.getElementById('edit-book-customer-name').value.trim(),
        car_id: newCarId,
        deposit_amount: getRawNumber(document.getElementById('edit-book-deposit').value),
        total_amount: getRawNumber(document.getElementById('edit-book-total').value),
        start_date: document.getElementById('edit-book-start-date').value,
        end_date: document.getElementById('edit-book-end-date').value
    };

    const updates = {
        [tPath(`bookings/${id}`, tid)]: { ...oldBooking, ...updatedFields }
    };

    if (oldCarId && oldCarId !== newCarId) {
        if (localCarsData[oldCarId]) updates[tPath(`cars/${oldCarId}/status`, tid)] = 'available';
        if (localCarsData[newCarId]) updates[tPath(`cars/${newCarId}/status`, tid)] = 'rented';
    }

    update(ref(db), updates)
        .then(() => {
            recordAuditLog("UPDATE", id, `Chỉnh sửa đơn thuê xe ${id} (Xe: ${oldCarId} -> ${newCarId})`);
            alert("Cập nhật đơn thuê xe thành công!");
            closeEditBookingModal();
        })
        .catch(err => {
            console.error("Lỗi cập nhật đơn:", err);
            alert("Lỗi khi cập nhật đơn: " + err.message);
        })
        .finally(() => {
            isEditingBookingSubmitBusy = false;
        });
});

window.deleteBookingData = function(bookingId, carId) {
    if (confirm(`Bạn có chắc chắn muốn hủy / xóa đơn đặt xe ${bookingId}?`)) {
        const tid = getTenantIdOrThrow();
        const updates = { [tPath(`bookings/${bookingId}`, tid)]: null };
        if (carId && localCarsData[carId]?.status === 'rented') {
            updates[tPath(`cars/${carId}/status`, tid)] = 'available';
        }

        update(ref(db), updates).then(() => {
            recordAuditLog("DELETE", bookingId, `Xóa/Hủy đơn thuê xe ${bookingId} (Xe ${carId})`);
            alert(`Đã xóa đơn ${bookingId}!`);
        });
    }
};

// ==========================================
// 11. KHÁCH HÀNG & NHÂN VIÊN
// ==========================================
function renderCustomerCards() {
    const container = document.getElementById('customer-card-container');
    if (!container) return;
    container.innerHTML = '';
    const keyword = document.getElementById('customer-search-input')?.value.trim().toLowerCase() || '';

    Object.keys(localCustomersData).forEach(id => {
        if (id.includes('CHUA_NHAP')) return;
        const ct = localCustomersData[id];
        if (keyword !== '' &&
            !id.toLowerCase().includes(keyword) &&
            !(ct.fullname || '').toLowerCase().includes(keyword) &&
            !(ct.phone || '').toLowerCase().includes(keyword)) {
            return;
        }

        let rentalCount = 0;
        Object.values(localHistoryData).forEach(hs => { if (hs.customer_id === id) rentalCount++; });

        const badge = rentalCount >= 5
            ? '<span class="bg-amber-100 text-amber-800 font-bold px-2 py-0.5 rounded text-[10px]">👑 VIP</span>'
            : rentalCount > 0
                ? `<span class="bg-emerald-100 text-emerald-800 font-bold px-2 py-0.5 rounded text-[10px]">${rentalCount} lượt thuê</span>`
                : '<span class="bg-slate-100 text-slate-600 font-semibold px-2 py-0.5 rounded text-[10px]">Khách mới</span>';

        container.innerHTML += `
            <div class="bg-white p-3.5 rounded-2xl border border-slate-100 shadow-sm space-y-2">
                <div class="flex justify-between items-start border-b border-slate-50 pb-2">
                    <div>
                        <div class="flex items-center gap-2">
                            <h5 class="font-bold text-xs text-slate-900">${escapeHtml(ct.fullname)}</h5>
                            ${badge}
                        </div>
                        <p class="text-[10px] font-mono text-slate-400 mt-0.5">CCCD: ${escapeHtml(id)}</p>
                    </div>
                    <div class="flex items-center gap-1">
                        <a href="tel:${escapeHtml(ct.phone)}" class="w-7 h-7 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center text-xs" title="Gọi điện"><i class="fa-solid fa-phone"></i></a>
                        <button type="button" onclick="editCustomerData('${escapeHtml(id)}')" class="w-7 h-7 bg-slate-50 text-slate-600 hover:text-emerald-600 rounded-lg flex items-center justify-center text-xs" title="Sửa hồ sơ"><i class="fa-solid fa-pen"></i></button>
                        <button type="button" onclick="deleteCustomerData('${escapeHtml(id)}')" class="w-7 h-7 bg-rose-50 text-rose-600 rounded-lg flex items-center justify-center text-xs" title="Xóa khách"><i class="fa-solid fa-trash"></i></button>
                    </div>
                </div>
                <div class="grid grid-cols-2 gap-1 text-[11px] text-slate-600">
                    <div>SĐT: <b class="font-mono text-slate-800">${escapeHtml(ct.phone)}</b></div>
                    <div>Email: <b>${escapeHtml(ct.email || '--')}</b></div>
                    <div class="col-span-2 truncate">Địa chỉ: <b>${escapeHtml(ct.address || '--')}</b></div>
                </div>
            </div>`;
    });

    if (container.innerHTML === '') {
        container.innerHTML = `<div class="p-6 text-center text-slate-400 text-xs">Không tìm thấy hồ sơ khách hàng nào. Bấm <b>"+ Thêm khách"</b> để tạo mới.</div>`;
    }
}

document.getElementById('customer-search-input')?.addEventListener('input', renderCustomerCards);

window.openAddCustomerModal = function() {
    document.getElementById('customer-form')?.reset();
    document.getElementById('cust-edit-mode').value = 'ADD';
    const idInput = document.getElementById('cust-id');
    if (idInput) idInput.disabled = false;
    document.getElementById('customer-modal-title').innerText = "Thêm hồ sơ khách hàng mới";
    document.getElementById('customer-modal')?.classList.remove('hidden');
};

window.editCustomerData = function(id) {
    const ct = localCustomersData[id];
    if (!ct) return;

    document.getElementById('cust-edit-mode').value = 'EDIT';
    const idInput = document.getElementById('cust-id');
    if (idInput) { idInput.value = id; idInput.disabled = true; }

    document.getElementById('cust-fullname').value = ct.fullname || '';
    document.getElementById('cust-phone').value = ct.phone || '';
    document.getElementById('cust-email').value = ct.email || '';
    document.getElementById('cust-company').value = ct.company || '';
    document.getElementById('cust-address').value = ct.address || '';
    document.getElementById('cust-referrer').value = ct.referrer || '';

    document.getElementById('customer-modal-title').innerText = "Sửa hồ sơ khách hàng: " + id;
    document.getElementById('customer-modal')?.classList.remove('hidden');
};

window.closeCustomerModal = function() {
    document.getElementById('customer-modal')?.classList.add('hidden');
};

document.getElementById('customer-form')?.addEventListener('submit', function(e) {
    e.preventDefault();
    const id = document.getElementById('cust-id').value.trim().toUpperCase();
    const data = {
        cccd_number: id,
        fullname: document.getElementById('cust-fullname').value.trim(),
        phone: document.getElementById('cust-phone').value.trim(),
        email: document.getElementById('cust-email').value.trim(),
        company: document.getElementById('cust-company').value.trim(),
        address: document.getElementById('cust-address').value.trim(),
        referrer: document.getElementById('cust-referrer').value.trim(),
        is_blacklist: localCustomersData[id]?.is_blacklist || false
    };

    update(tRef(`customers/${id}`), data).then(() => {
        recordAuditLog(localCustomersData[id] ? "UPDATE" : "CREATE", id, `Lưu hồ sơ khách hàng ${data.fullname}`);
        alert("Lưu hồ sơ khách hàng thành công!");
        closeCustomerModal();
    });
});

window.deleteCustomerData = function(id) {
    if (confirm(`Bạn có chắc chắn muốn xóa vĩnh viễn hồ sơ khách hàng ${id}?`)) {
        remove(tRef(`customers/${id}`)).then(() => {
            recordAuditLog("DELETE", id, `Xóa hồ sơ khách hàng ${id}`);
            alert("Đã xóa xong hồ sơ khách hàng!");
        });
    }
};

function renderStaffCards() {
    const container = document.getElementById('staff-card-container');
    if (!container) return;
    container.innerHTML = '';
    const keyword = document.getElementById('staff-search-input')?.value.trim().toLowerCase() || '';

    const permLabels = {
        dashboard: "Tổng quan",
        cars: "Đội xe",
        bookings: "Đơn xe",
        customers: "Khách hàng",
        maintenance: "Bảo dưỡng",
        finance: "Thu chi",
        reports: "Báo cáo",
        staff: "Nhân viên",
        settings: "Cài đặt",
        history: "Lịch sử",
        license: "Bản quyền"
    };

    Object.keys(localStaffData).forEach(phone => {
        const stf = localStaffData[phone];
        if (keyword !== '' &&
            !phone.toLowerCase().includes(keyword) &&
            !(stf.fullname || '').toLowerCase().includes(keyword)) {
            return;
        }

        const statusBadge = stf.status === 'LOCKED'
            ? '<span class="bg-rose-100 text-rose-700 font-bold px-1.5 py-0.5 rounded text-[10px]">🔴 Đã khóa</span>'
            : '<span class="bg-emerald-100 text-emerald-700 font-bold px-1.5 py-0.5 rounded text-[10px]">🟢 Hoạt động</span>';

        const staffPerms = stf.permissions || [];
        const permsHTML = staffPerms.length > 0
            ? staffPerms.map(p => `<span class="bg-slate-100 text-slate-700 text-[9px] font-semibold px-1.5 py-0.5 rounded">${escapeHtml(permLabels[p] || p)}</span>`).join('')
            : `<span class="text-[9px] text-rose-500 italic">Chưa được cấp quyền nào</span>`;

        container.innerHTML += `
            <div class="bg-white p-3.5 rounded-2xl border border-slate-100 shadow-sm space-y-2">
                <div class="flex justify-between items-start border-b border-slate-50 pb-2">
                    <div class="space-y-1">
                        <div class="flex items-center gap-2">
                            <h5 class="font-bold text-xs text-slate-900">${escapeHtml(stf.fullname)}</h5>
                            ${statusBadge}
                        </div>
                        <p class="text-[10px] font-mono text-slate-400">SĐT: ${escapeHtml(phone)}</p>
                    </div>
                    <div class="flex items-center gap-1">
                        <button type="button" onclick="editStaffData('${escapeHtml(phone)}')" class="w-7 h-7 bg-slate-50 text-slate-600 hover:text-emerald-600 rounded-lg flex items-center justify-center text-xs" title="Sửa quyền / Mật khẩu"><i class="fa-solid fa-pen"></i></button>
                        <button type="button" onclick="deleteStaffData('${escapeHtml(phone)}')" class="w-7 h-7 bg-rose-50 text-rose-600 rounded-lg flex items-center justify-center text-xs" title="Xóa tài khoản"><i class="fa-solid fa-trash"></i></button>
                    </div>
                </div>
                <div class="flex flex-wrap gap-1 pt-1">
                    <span class="text-[9px] font-bold text-slate-400 uppercase self-center mr-1">Quyền:</span>
                    ${permsHTML}
                </div>
            </div>`;
    });

    if (container.innerHTML === '') {
        container.innerHTML = `<div class="p-6 text-center text-slate-400 text-xs">Chưa có tài khoản nhân viên nào. Bấm <b>"+ Thêm nhân viên"</b> để khởi tạo.</div>`;
    }
}

document.getElementById('staff-search-input')?.addEventListener('input', renderStaffCards);

window.openAddStaffModal = function() {
    document.getElementById('staff-form')?.reset();
    document.getElementById('staff-edit-mode').value = 'ADD';
    const phoneInput = document.getElementById('staff-phone');
    if (phoneInput) phoneInput.disabled = false;
    document.getElementById('staff-modal-title').innerText = "Thêm tài khoản nhân viên mới";
    updateRolePermissionPreview();
    document.getElementById('staff-modal')?.classList.remove('hidden');
};

window.closeStaffModal = function() {
    document.getElementById('staff-modal')?.classList.add('hidden');
};

document.getElementById('staff-role')?.addEventListener('change', updateRolePermissionPreview);

function updateRolePermissionPreview() {
    const role = document.getElementById('staff-role')?.value || 'DISPATCHER';
    const preview = document.getElementById('role-permission-preview');
    if (!preview) return;

    const maps = {
        ADMIN: "✓ Toàn quyền quản trị hệ thống, xem báo cáo doanh thu, chỉnh sửa Sổ Quỹ & quản lý nhân viên.",
        MANAGER: "✓ Quản lý đơn, duyệt thu chi, chỉnh sửa/xóa phiếu thu chi, sửa giá xe & xử lý sự cố bến bãi.",
        ACCOUNTANT: "✓ Quản lý Sổ Quỹ Thu Chi, xuất báo cáo tài chính & theo dõi công nợ.",
        DISPATCHER: "✓ Chỉ truy cập module Giao/Trả xe, Quét QR, Chụp ảnh checklist 8 góc & lấy chữ ký.",
        SALE: "✓ Tra cứu xe trống, lập đơn giữ xe cọc trước & quản lý hồ sơ khách hàng."
    };

    preview.innerHTML = maps[role] || maps.DISPATCHER;
}

document.getElementById('staff-form')?.addEventListener('submit', function(e) {
    e.preventDefault();
    const tid = getTenantIdOrThrow();
    const phone = document.getElementById('staff-phone').value.trim();
    const fullname = document.getElementById('staff-fullname').value.trim();
    const password = document.getElementById('staff-password').value.trim();
    const status = document.getElementById('staff-status').value;
    const role = document.getElementById('staff-role')?.value || 'DISPATCHER';

    const selectedPermissions = [];
    document.querySelectorAll('input[name="staff-perm"]:checked').forEach(cb => {
        selectedPermissions.push(cb.value);
    });

    const staffData = {
        tenant_id: tid,
        phone,
        fullname,
        password,
        role,
        status,
        permissions: selectedPermissions
    };

    set(tRef(`staff/${phone}`), staffData).then(() => {
        recordAuditLog(localStaffData[phone] ? "UPDATE" : "CREATE", phone, `Lưu tài khoản nhân viên ${fullname} (${role})`);
        alert("Lưu tài khoản nhân viên thành công!");
        closeStaffModal();
        renderStaffCards();
    }).catch(err => {
        alert("Lỗi: " + err.message);
    });
});

window.editStaffData = function(phone) {
    const staff = localStaffData[phone];
    if (!staff) return;

    document.getElementById('staff-phone').value = phone;
    document.getElementById('staff-fullname').value = staff.fullname || '';
    document.getElementById('staff-password').value = staff.password || '';
    document.getElementById('staff-status').value = staff.status || 'ACTIVE';
    if (document.getElementById('staff-role')) document.getElementById('staff-role').value = staff.role || 'DISPATCHER';

    const staffPerms = staff.permissions || [];
    document.querySelectorAll('input[name="staff-perm"]').forEach(cb => {
        cb.checked = staffPerms.includes(cb.value);
    });

    updateRolePermissionPreview();
    document.getElementById('staff-modal-title').innerText = "Sửa tài khoản nhân viên: " + phone;
    document.getElementById('staff-modal')?.classList.remove('hidden');
};

window.deleteStaffData = function(phone) {
    if (confirm(`Bạn có chắc chắn muốn xóa vĩnh viễn tài khoản nhân viên ${phone}?`)) {
        remove(tRef(`staff/${phone}`)).then(() => {
            recordAuditLog("DELETE", phone, `Xóa tài khoản nhân viên ${phone}`);
            alert("Đã xóa tài khoản nhân viên!");
        });
    }
};

// ==========================================
// 12. LỊCH SỬ & GIA HẠN HỢP ĐỒNG
// ==========================================
function renderHistoryCards() {
    const container = document.getElementById('history-card-container');
    const badge = document.getElementById('history-total-badge');
    if (!container) return;
    container.innerHTML = '';

    const keyword = document.getElementById('history-search-input')?.value.trim().toLowerCase() || '';
    const statusFilter = document.getElementById('history-filter-status')?.value || 'ALL';
    const canEditDelete = canManageSensitiveRecords();

    let count = 0;
    const combinedList = [];

    Object.keys(localBookingsData).forEach(id => {
        combinedList.push({ id, type: 'BOOKING', ...localBookingsData[id] });
    });

    Object.keys(localHistoryData).reverse().forEach(id => {
        combinedList.push({ id, type: 'HISTORY', status: 'COMPLETED', ...localHistoryData[id] });
    });

    combinedList.forEach(item => {
        const st = (item.status || 'completed').toUpperCase();
        if (statusFilter !== 'ALL' && st !== statusFilter) return;

        const matchKeyword = !keyword ||
            item.id.toLowerCase().includes(keyword) ||
            (item.customer_name || '').toLowerCase().includes(keyword) ||
            (item.car_id || '').toLowerCase().includes(keyword);

        if (!matchKeyword) return;
        count++;

        let statusBadge = '';
        let actionButtons = '';

        if (st === 'ACTIVE') {
            statusBadge = '<span class="bg-emerald-100 text-emerald-800 font-bold px-2 py-0.5 rounded text-[10px]">🛵 Đang cho thuê (Đã giao)</span>';
            actionButtons = `
                <button type="button" onclick="exportContractPDF('${escapeHtml(item.id)}')" class="bg-slate-100 hover:bg-slate-200 text-slate-700 px-2.5 py-1 rounded-xl font-bold transition flex items-center gap-1 text-[11px]" title="Xuất hợp đồng PDF"><i class="fa-solid fa-file-pdf text-rose-500"></i></button>
                <button type="button" onclick="openExtendModal('${escapeHtml(item.id)}')" class="bg-amber-50 text-amber-700 border border-amber-200 px-2.5 py-1 rounded-xl font-bold transition flex items-center gap-1 text-[11px]" title="Gia hạn"><i class="fa-solid fa-calendar-plus"></i></button>
                <button type="button" onclick="openReturnModal('${escapeHtml(item.id)}')" class="bg-slate-900 text-white px-3 py-1 rounded-xl font-bold transition shadow-sm text-[11px]">Nhận xe</button>
            `;
        } else if (st === 'CONFIRMED') {
            statusBadge = '<span class="bg-amber-50 text-amber-700 font-bold px-2 py-0.5 rounded text-[10px]">⏳ Chờ lấy xe</span>';
            actionButtons = `
                <button type="button" onclick="exportContractPDF('${escapeHtml(item.id)}')" class="bg-slate-100 hover:bg-slate-200 text-slate-700 px-2.5 py-1 rounded-xl font-bold transition flex items-center gap-1 text-[11px]" title="Xuất hợp đồng PDF"><i class="fa-solid fa-file-pdf text-rose-500"></i></button>
                <button type="button" onclick="dispatchCarToCustomer('${escapeHtml(item.id)}')" class="bg-emerald-600 text-white px-3 py-1 rounded-xl font-bold text-[11px]">Giao xe</button>
            `;
        } else {
            statusBadge = '<span class="bg-slate-100 text-slate-600 font-bold px-2 py-0.5 rounded text-[10px]">✅ Đã hoàn tất</span>';
            actionButtons = `
                <button type="button" onclick="exportContractPDF('${escapeHtml(item.id)}')" class="bg-slate-100 hover:bg-slate-200 text-slate-700 px-2.5 py-1 rounded-xl font-bold transition flex items-center gap-1 text-[11px]" title="Xuất hợp đồng PDF"><i class="fa-solid fa-file-pdf text-rose-500"></i></button>
                <span class="text-[10px] font-black text-emerald-600">+${Number(item.final_collected || item.total_amount || 0).toLocaleString('vi-VN')} đ</span>
            `;
        }

        const adminToolBtns = canEditDelete ? `
            <div class="flex items-center gap-1 border-l pl-2 border-slate-200 ml-1">
                <button type="button" onclick="deleteHistoryContract('${escapeHtml(item.id)}', '${escapeHtml(item.type)}', '${escapeHtml(item.car_id)}')" class="w-7 h-7 bg-rose-50 hover:bg-rose-100 text-rose-600 rounded-lg flex items-center justify-center text-xs transition" title="Xóa hợp đồng"><i class="fa-solid fa-trash"></i></button>
            </div>` : '';

        container.innerHTML += `
            <div class="bg-white p-3.5 rounded-2xl border border-slate-100 shadow-sm space-y-2">
                <div class="flex justify-between items-center border-b border-slate-50 pb-2">
                    <div class="flex items-center gap-2">
                        <span class="font-mono font-bold text-xs text-emerald-600">${escapeHtml(item.id)}</span>
                        ${statusBadge}
                    </div>
                    <span class="text-[10px] text-slate-400 font-mono"><i class="fa-solid fa-motorcycle mr-1 text-emerald-600"></i><b>${escapeHtml(item.car_id)}</b></span>
                </div>
                <div class="flex justify-between items-center">
                    <div class="space-y-0.5">
                        <h5 class="font-bold text-xs text-slate-900">${escapeHtml(item.customer_name || 'Khách lẻ')}</h5>
                        <p class="text-[10px] text-slate-500">📅 Nhận: <b>${item.start_date ? new Date(item.start_date).toLocaleString('vi-VN') : '--'}</b></p>
                        <p class="text-[10px] text-slate-500">🏁 Trả dự kiến: <b>${item.end_date ? new Date(item.end_date).toLocaleString('vi-VN') : '--'}</b></p>
                    </div>
                    <div class="flex items-center gap-1.5">
                        ${actionButtons}
                        ${adminToolBtns}
                    </div>
                </div>
            </div>`;
    });

    if (badge) badge.innerText = `${count} đơn`;
    if (container.innerHTML === '') {
        container.innerHTML = `<div class="p-6 text-center text-slate-400 text-xs">Không tìm thấy hợp đồng nào phù hợp với bộ lọc.</div>`;
    }
}

window.openExtendModal = function(bookingId) {
    const bk = localBookingsData[bookingId];
    if (!bk) return;

    document.getElementById('extend-booking-id').value = bookingId;
    document.getElementById('ext-view-id').innerText = bookingId;
    document.getElementById('ext-view-cust').innerText = bk.customer_name;
    document.getElementById('ext-view-olddate').innerText = bk.end_date ? new Date(bk.end_date).toLocaleString('vi-VN') : '--';
    if (bk.end_date) document.getElementById('extend-new-end-date').value = bk.end_date;

    document.getElementById('extend-booking-modal')?.classList.remove('hidden');
};

window.closeExtendModal = function() {
    document.getElementById('extend-booking-modal')?.classList.add('hidden');
};

document.getElementById('extend-booking-form')?.addEventListener('submit', function(e) {
    e.preventDefault();
    const tid = getTenantIdOrThrow();
    const id = document.getElementById('extend-booking-id').value;
    const newEndDate = document.getElementById('extend-new-end-date').value;
    const extraAmount = getRawNumber(document.getElementById('extend-extra-amount').value);
    const note = document.getElementById('extend-note').value.trim();

    const bk = localBookingsData[id];
    if (!bk) return;

    const updates = {
        [tPath(`bookings/${id}/end_date`, tid)]: newEndDate,
        [tPath(`bookings/${id}/total_amount`, tid)]: Number(bk.total_amount || 0) + extraAmount
    };

    if (extraAmount > 0) {
        const cfId = "CF" + Date.now();
        updates[tPath(`cashflow/${cfId}`, tid)] = {
            type: "INCOME",
            amount: extraAmount,
            method: "BANK",
            note: `Phụ thu gia hạn hợp đồng ${id} (${bk.customer_name}): ${note || 'Thu thêm tiền thuê xe'}`,
            created_at: new Date().toISOString()
        };
    }

    update(ref(db), updates).then(() => {
        recordAuditLog("UPDATE", id, `Gia hạn hợp đồng ${id} đến ${newEndDate}. Phụ thu: ${extraAmount.toLocaleString('vi-VN')} đ`);
        const tgMsg = `⏱️ <b>GIA HẠN HỢP ĐỒNG [${id}] (${tid})</b>\n👤 Khách: <b>${escapeHtml(bk.customer_name)}</b>\n📅 Hạn trả mới: <b>${new Date(newEndDate).toLocaleString('vi-VN')}</b>\n💰 Phụ thu: <b>${extraAmount.toLocaleString('vi-VN')} đ</b>`;
        if (localSettingsData.notify_booking !== false) window.sendTelegramNotification(tgMsg);
        alert("Đã gia hạn hợp đồng thành công!");
        closeExtendModal();
        renderHistoryCards();
    }).catch(err => alert("Lỗi khi gia hạn: " + err.message));
});

window.deleteHistoryContract = function(id, type, carId) {
    if (!canManageSensitiveRecords()) {
        alert("Chỉ tài khoản Admin hoặc Quản lý mới có quyền xóa hợp đồng!");
        return;
    }

    const reason = prompt(`XÁC NHẬN XÓA HỢP ĐỒNG ${id}\nNhập lý do xóa hợp đồng này khỏi hệ thống:`);
    if (reason !== null && reason.trim() !== "") {
        const tid = getTenantIdOrThrow();
        const subPath = type === 'BOOKING' ? `bookings/${id}` : `history/${id}`;
        const updates = { [tPath(subPath, tid)]: null };
        if (type === 'BOOKING' && carId) updates[tPath(`cars/${carId}/status`, tid)] = 'available';

        update(ref(db), updates).then(() => {
            recordAuditLog("DELETE", id, `Xóa vĩnh viễn hợp đồng ${id} (${type}). Lý do: ${reason}`);
            alert(`Đã xóa hợp đồng ${id} thành công!`);
            renderHistoryCards();
        }).catch(err => alert("Lỗi khi xóa: " + err.message));
    }
};

// ==========================================
// 13. AUTH ENGINE (ĐĂNG NHẬP & SESSION HỖ TRỢ CẢ tenants/ VÀ LEGACY kh001/)
// ==========================================
function checkAuthSession() {
    const savedUser = localStorage.getItem('ht_rental_logged_user');
    if (savedUser) {
        try {
            const parsed = JSON.parse(savedUser);
            const tid = normalizeTenantId(parsed?.tenant_id || getActiveTenantId());
            const mode = parsed?.tenant_mode || getActiveTenantMode();
            if (tid && parsed?.phone) {
                setActiveSession({ ...parsed, tenant_id: tid, tenant_mode: mode }, false, mode);
                return;
            }
        } catch (e) {
            localStorage.removeItem('ht_rental_logged_user');
        }
    }
    const tenantInput = document.getElementById('login-tenant-id');
    if (tenantInput && getActiveTenantId()) {
        tenantInput.value = getActiveTenantId();
    }
    document.getElementById('login-modal')?.classList.remove('hidden');
}

document.getElementById('login-form')?.addEventListener('submit', async function(e) {
    e.preventDefault();
    const rawTenant = document.getElementById('login-tenant-id')?.value || '';
    const tenantInput = normalizeTenantId(rawTenant || getActiveTenantId());
    const phone = document.getElementById('login-phone').value.trim();
    const password = document.getElementById('login-password').value.trim();
    const errorMsg = document.getElementById('login-error-msg');
    if (errorMsg) errorMsg.classList.add('hidden');

    if (!tenantInput) {
        showLoginError("Vui lòng nhập Mã Khách Hàng (VD: KH001 hoặc KH0001)!");
        return;
    }

    try {
        const access = await resolveTenantAccess(db, tenantInput);
        if (!access.exists) {
            showLoginError(`Mã khách hàng ${tenantInput} không tồn tại!`);
            return;
        }

        const { tenantId, mode, meta } = access;
        if (meta?.status === 'LOCKED') {
            showLoginError(`Mã khách hàng ${tenantId} đã bị khóa!`);
            return;
        }

        const staffPath = tenantPath(tenantId, `staff/${phone}`, mode);
        const staffSnap = await get(ref(db, staffPath));
        const staffData = staffSnap.val();

        if (!staffData) {
            if (phone === 'admin' && password === '777999') {
                const tenantAdmin = {
                    tenant_id: tenantId,
                    phone: "admin",
                    fullname: `Quản Trị Viên (${tenantId})`,
                    password,
                    role: "ADMIN",
                    status: "ACTIVE",
                    permissions: ["dashboard", "cars", "bookings", "customers", "maintenance", "finance", "reports", "staff", "settings", "history", "license"],
                    created_at: new Date().toISOString()
                };
                await set(ref(db, staffPath), tenantAdmin);
                setActiveSession(tenantAdmin, true, mode);
                return;
            }
            showLoginError("Tài khoản SĐT này không tồn tại trong khách hàng này!");
            return;
        }

        if (staffData.status === 'LOCKED') {
            showLoginError("Tài khoản của bạn đã bị khóa!");
            return;
        }
        if (staffData.password !== password) {
            showLoginError("Mật khẩu không chính xác!");
            return;
        }

        setActiveSession({ phone, tenant_id: tenantId, ...staffData }, true, mode);
    } catch (err) {
        console.error("Login error:", err);
        showLoginError("Không thể kết nối máy chủ xác thực!");
    }
});

function showLoginError(msg) {
    const errorMsg = document.getElementById('login-error-msg');
    if (errorMsg) {
        errorMsg.innerText = msg;
        errorMsg.classList.remove('hidden');
    }
}

function applyUserPermissions(user) {
    const nameNode = document.getElementById('header-user-name');
    if (nameNode) {
        const roleTitles = {
            ADMIN: 'Admin',
            MANAGER: 'Quản lý',
            ACCOUNTANT: 'Kế toán',
            DISPATCHER: 'Giao/Trả xe',
            SALE: 'Sale'
        };
        nameNode.innerText = `${user.fullname} (${roleTitles[user.role] || 'Nhân viên'})`;
    }
}

window.handleLogout = function() {
    if (confirm("Bạn có chắc chắn muốn đăng xuất khỏi ứng dụng?")) {
        stopRealtimeSync();
        localStorage.removeItem('ht_rental_logged_user');
        currentLoggedUser = null;
        window.currentUserRole = null;
        window.currentUserPermissions = null;
        resetLocalTenantState();
        location.reload();
    }
};

// ==========================================
// 14. GIAO XE, QUÉT QR, CCCD & CHỮ KÝ
// ==========================================
window.dispatchCarToCustomer = function(bookingId) {
    const bk = localBookingsData[bookingId];
    if (!bk) return;

    window.currentAssignedCarId = bk.car_id;
    uploadedDispatchImages = [];
    renderDispatchPhotoPreviews();

    document.getElementById('dispatch-booking-id').value = bookingId;
    document.getElementById('dispatch-customer-cccd').value = bk.customer_id && !bk.customer_id.includes('CHUA_NHAP') ? bk.customer_id : '';
    document.getElementById('qr-result-text').innerText = "Chưa quét";

    const readerDiv = document.getElementById('qr-reader');
    if (readerDiv) readerDiv.classList.add('hidden');
    const stopBtn = document.getElementById('qr-stop-btn');
    if (stopBtn) stopBtn.classList.add('hidden');
    const toggleBtn = document.getElementById('qr-toggle-btn');
    if (toggleBtn) {
        toggleBtn.innerText = "Bật camera quét QR";
        toggleBtn.disabled = false;
        toggleBtn.className = "w-full py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold transition shadow-sm flex items-center justify-center gap-1.5";
    }

    document.getElementById('dispatch-modal')?.classList.remove('hidden');

    setTimeout(() => {
        const canvas = document.getElementById('dispatch-sig-pad');
        if (canvas && typeof SignaturePad !== 'undefined') {
            canvas.width = canvas.offsetWidth;
            canvas.height = canvas.offsetHeight;
            dispatchSigPadInstance = new SignaturePad(canvas);
        }
    }, 300);
};

window.toggleQrScanner = function() {
    const readerDiv = document.getElementById('qr-reader');
    const stopBtn = document.getElementById('qr-stop-btn');
    const toggleBtn = document.getElementById('qr-toggle-btn');
    if (!readerDiv) return;

    if (readerDiv.classList.contains('hidden')) {
        readerDiv.classList.remove('hidden');
        if (stopBtn) stopBtn.classList.remove('hidden');
        if (toggleBtn) {
            toggleBtn.innerText = "Đang mở camera...";
            toggleBtn.disabled = true;
        }

        try {
            if (html5QrCodeScanner) html5QrCodeScanner.clear().catch(() => {});
            html5QrCodeScanner = new Html5Qrcode("qr-reader");

            html5QrCodeScanner.start(
                { facingMode: "environment" },
                { fps: 15, qrbox: { width: 250, height: 250 } },
                (decodedText) => {
                    const scannedCarId = decodedText.trim().toUpperCase();
                    const bookingId = document.getElementById('dispatch-booking-id').value;
                    const bk = localBookingsData[bookingId];
                    window.currentAssignedCarId = bk ? bk.car_id : scannedCarId;

                    if (bk) {
                        const bookedCarId = (bk.car_id || '').trim().toUpperCase();
                        if (scannedCarId !== bookedCarId) {
                            const confirmChange = confirm(`⚠️ CẢNH BÁO: Bạn đang quét nhầm xe so với đơn đặt!\n\n- Xe trên đơn đặt: [${bookedCarId}]\n- Xe bạn vừa quét: [${scannedCarId}]\n\n👉 Bấm [OK] để ĐỒNG Ý ĐỔI sang giao xe này luôn.\n👉 Bấm [Cancel] để HỦY và quét lại đúng xe.`);
                            if (!confirmChange) {
                                document.getElementById('qr-result-text').innerText = `❌ HỦY QUÉT (LỆCH XE)`;
                                stopQrScanner();
                                return;
                            }
                            window.currentAssignedCarId = scannedCarId;
                            document.getElementById('qr-result-text').innerText = `✅ ĐÃ ĐỔI SANG XE: ${scannedCarId}`;
                        } else {
                            document.getElementById('qr-result-text').innerText = `✅ KHỚP XE: ${scannedCarId}`;
                        }
                    }
                    stopQrScanner();
                },
                () => {}
            ).then(() => {
                if (toggleBtn) {
                    toggleBtn.innerText = "Bật camera quét QR";
                    toggleBtn.disabled = false;
                }
            }).catch(err => {
                console.warn("Không mở được Camera QR:", err);
                document.getElementById('qr-result-text').innerText = "⚠️ Không thể bật Camera";
                stopQrScanner();
            });
        } catch (e) {
            console.error("Lỗi khởi tạo QR:", e);
            stopQrScanner();
        }
    } else {
        stopQrScanner();
    }
};

window.stopQrScanner = function() {
    const readerDiv = document.getElementById('qr-reader');
    const stopBtn = document.getElementById('qr-stop-btn');
    const toggleBtn = document.getElementById('qr-toggle-btn');

    if (html5QrCodeScanner) {
        html5QrCodeScanner.stop()
            .then(() => html5QrCodeScanner.clear())
            .catch(() => {})
            .finally(() => { html5QrCodeScanner = null; });
    }

    if (readerDiv) readerDiv.classList.add('hidden');
    if (stopBtn) stopBtn.classList.add('hidden');
    if (toggleBtn) {
        toggleBtn.innerText = "Bật camera quét QR";
        toggleBtn.disabled = false;
        toggleBtn.className = "w-full py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold transition shadow-sm flex items-center justify-center gap-1.5";
    }
};

window.toggleCccdScanner = function() {
    const container = document.getElementById('cccd-scanner-container');
    if (!container) return;

    if (container.classList.contains('hidden')) {
        container.classList.remove('hidden');
        try {
            if (cccdHtml5QrCode) cccdHtml5QrCode.clear().catch(() => {});
            cccdHtml5QrCode = new Html5Qrcode("cccd-reader");

            cccdHtml5QrCode.start(
                { facingMode: "environment" },
                { fps: 15, qrbox: { width: 280, height: 120 } },
                (decodedText) => {
                    const extractedCccd = decodedText.includes('|')
                        ? decodedText.split('|')[0].trim()
                        : decodedText.trim();
                    document.getElementById('dispatch-customer-cccd').value = extractedCccd;
                    alert(`Quét thành công số CCCD: ${extractedCccd}`);
                    stopCccdScanner();
                },
                () => {}
            ).catch(err => {
                console.warn("Không mở được camera quét CCCD:", err);
                alert("Không thể khởi động camera quét CCCD! Vui lòng kiểm tra quyền truy cập camera.");
                container.classList.add('hidden');
            });
        } catch (e) {
            console.error("Lỗi khởi tạo quét CCCD:", e);
        }
    } else {
        stopCccdScanner();
    }
};

window.stopCccdScanner = function() {
    const container = document.getElementById('cccd-scanner-container');
    if (cccdHtml5QrCode) {
        cccdHtml5QrCode.stop()
            .then(() => cccdHtml5QrCode.clear())
            .catch(() => {})
            .finally(() => { cccdHtml5QrCode = null; });
    }
    if (container) container.classList.add('hidden');
};

window.closeDispatchModal = function() {
    stopQrScanner();
    stopCccdScanner();
    document.getElementById('dispatch-modal')?.classList.add('hidden');
};

window.clearDispatchSig = function() {
    if (dispatchSigPadInstance) {
        dispatchSigPadInstance.clear();
    } else {
        const canvas = document.getElementById('dispatch-sig-pad');
        const ctx = canvas?.getContext('2d');
        if (canvas && ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
};

window.triggerPhotoCapture = function() {
    if (uploadedDispatchImages.length >= 3) {
        alert("Bạn đã chụp tối đa 3 hình ảnh hiện trạng xe cho phép!");
        return;
    }
    document.getElementById('dispatch-photos').click();
};

window.handleDispatchPhotosSelected = function(event) {
    const file = event.target.files?.[0];
    if (!file) return;

    if (uploadedDispatchImages.length >= 3) {
        alert("Chỉ được phép tải lên tối đa 3 hình ảnh bàn giao!");
        return;
    }

    const reader = new FileReader();
    reader.onload = function(e) {
        uploadedDispatchImages.push(e.target.result);
        renderDispatchPhotoPreviews();
    };
    reader.readAsDataURL(file);
    event.target.value = '';
};

function renderDispatchPhotoPreviews() {
    const previewContainer = document.getElementById('dispatch-photo-preview');
    if (!previewContainer) return;

    if (uploadedDispatchImages.length === 0) {
        previewContainer.innerHTML = '<span class="col-span-4 text-[10px] text-slate-400 text-center italic">Chưa có ảnh chụp nào được chọn.</span>';
        return;
    }

    previewContainer.innerHTML = uploadedDispatchImages.map((imgSrc, index) => `
        <div class="relative rounded-xl overflow-hidden border border-slate-200 aspect-square bg-slate-100 shadow-sm">
            <img src="${imgSrc}" class="w-full h-full object-cover" alt="Ảnh ${index + 1}">
            <button type="button" onclick="removeDispatchPhoto(${index})" class="absolute top-1 right-1 bg-rose-600 text-white rounded-full w-5 h-5 flex items-center justify-center text-[10px] shadow" title="Xóa ảnh">&times;</button>
            <span class="absolute bottom-0 inset-x-0 bg-slate-950/60 text-white text-[8px] text-center font-bold py-0.5">Ảnh ${index + 1}/3</span>
        </div>
    `).join('');
}

window.removeDispatchPhoto = function(index) {
    uploadedDispatchImages.splice(index, 1);
    renderDispatchPhotoPreviews();
};

document.getElementById('dispatch-form')?.addEventListener('submit', function(e) {
    e.preventDefault();
    const tid = getTenantIdOrThrow();
    const id = document.getElementById('dispatch-booking-id').value;
    const cccd = document.getElementById('dispatch-customer-cccd').value.trim().toUpperCase();
    const startKm = Number(document.getElementById('dispatch-km').value) || 0;

    if (!cccd) {
        alert("Vui lòng nhập số CCCD khách hàng!");
        return;
    }

    const bk = localBookingsData[id];
    if (!bk) {
        alert("Không tìm thấy thông tin đơn hàng!");
        return;
    }

    const originalCarId = bk.car_id;
    const assignedCarId = window.currentAssignedCarId || originalCarId;
    const signatureData = dispatchSigPadInstance && !dispatchSigPadInstance.isEmpty()
        ? dispatchSigPadInstance.toDataURL()
        : '';

    const updates = {
        [tPath(`bookings/${id}/customer_id`, tid)]: cccd,
        [tPath(`bookings/${id}/status`, tid)]: 'active',
        [tPath(`bookings/${id}/start_odometer`, tid)]: startKm,
        [tPath(`bookings/${id}/car_id`, tid)]: assignedCarId,
        [tPath(`bookings/${id}/dispatch_photos`, tid)]: uploadedDispatchImages || [],
        [tPath(`bookings/${id}/customer_signature`, tid)]: signatureData
    };

    if (originalCarId === assignedCarId) {
        updates[tPath(`cars/${originalCarId}/status`, tid)] = 'rented';
        updates[tPath(`cars/${originalCarId}/odometer`, tid)] = startKm;
    } else {
        updates[tPath(`cars/${originalCarId}/status`, tid)] = 'available';
        updates[tPath(`cars/${assignedCarId}/status`, tid)] = 'rented';
        updates[tPath(`cars/${assignedCarId}/odometer`, tid)] = startKm;
    }

    update(ref(db), updates).then(() => {
        recordAuditLog("UPDATE", id, `Bàn giao xe thực tế ${assignedCarId} cho hợp đồng ${id} (CCCD: ${cccd})`);
        const tgMsg = `🗝️ <b>BÀN GIAO XE THÀNH CÔNG [${id}] (${tid})</b>\n🛵 Xe giao: <b>${escapeHtml(assignedCarId)}</b>\n👤 CCCD: <b>${escapeHtml(cccd)}</b>\n🏁 Odo giao: <b>${startKm} Km</b>`;
        if (localSettingsData.notify_dispatch !== false) window.sendTelegramNotification(tgMsg);
        alert("Bàn giao xe thành công! Trạng thái đội xe đã được đồng bộ chính xác.");
        window.closeDispatchModal();
    }).catch(err => alert("Lỗi khi bàn giao xe: " + err.message));
});

// ==========================================
// 15. TRẢ XE & QUYẾT TOÁN HỢP ĐỒNG
// ==========================================
window.openReturnModal = function(bookingId) {
    const bk = localBookingsData[bookingId];
    if (!bk) {
        alert("Không tìm thấy thông tin hợp đồng đang chạy!");
        return;
    }

    document.getElementById('return-booking-id').value = bookingId;
    document.getElementById('return-modal-id').innerText = "Mã HĐ: " + bookingId;
    document.getElementById('return-car-id').value = bk.car_id;
    document.getElementById('return-start-odo').value = bk.start_odometer || 0;

    document.getElementById('ret-view-cust').innerText = bk.customer_name || 'Khách lẻ';
    document.getElementById('ret-view-car').innerText = bk.car_id;
    document.getElementById('ret-view-baseprice').innerText = Number(bk.total_amount || 0).toLocaleString('vi-VN') + " đ";
    document.getElementById('ret-view-deposit').innerText = Number(bk.deposit_amount || 0).toLocaleString('vi-VN') + " đ";

    document.getElementById('return-odometer').value = bk.start_odometer || 0;
    document.getElementById('return-fuel-surcharge').value = "0";
    document.getElementById('return-time-surcharge').value = "0";
    document.getElementById('return-surcharge').value = "0";
    document.getElementById('return-notes').value = "";

    activeBaseAmount = Number(bk.total_amount || 0);
    activeDepositAmount = Number(bk.deposit_amount || 0);

    calculateLiveFinalBilling();
    document.getElementById('return-modal')?.classList.remove('hidden');
};

window.closeReturnModal = function() {
    document.getElementById('return-modal')?.classList.add('hidden');
};

function calculateLiveFinalBilling() {
    const fuelSurcharge = getRawNumber(document.getElementById('return-fuel-surcharge')?.value || '0');
    const timeSurcharge = getRawNumber(document.getElementById('return-time-surcharge')?.value || '0');
    const otherSurcharge = getRawNumber(document.getElementById('return-surcharge')?.value || '0');

    const totalSurcharge = fuelSurcharge + timeSurcharge + otherSurcharge;
    const displayNode = document.getElementById('return-live-billing');
    const subtextNode = document.getElementById('return-live-subtext');
    if (!displayNode) return;

    const totalPayable = activeBaseAmount + totalSurcharge;
    const finalAmount = totalPayable - activeDepositAmount;

    if (finalAmount > 0) {
        displayNode.innerText = `Thu thêm: +${finalAmount.toLocaleString('vi-VN')} đ`;
        displayNode.className = "text-xl font-black text-emerald-700";
        if (subtextNode) subtextNode.innerText = `Tổng phí (${totalPayable.toLocaleString('vi-VN')} đ) - Đã cọc (${activeDepositAmount.toLocaleString('vi-VN')} đ)`;
    } else if (finalAmount < 0) {
        displayNode.innerText = `Hoàn cọc lại cho khách: ${Math.abs(finalAmount).toLocaleString('vi-VN')} đ`;
        displayNode.className = "text-xl font-black text-amber-600";
        if (subtextNode) subtextNode.innerText = `Khách được hoàn lại tiền cọc thừa`;
    } else {
        displayNode.innerText = "Cân bằng: 0 đ (Đủ tiền cọc)";
        displayNode.className = "text-xl font-black text-blue-600";
        if (subtextNode) subtextNode.innerText = `Tiền cọc vừa tròn chi phí hợp đồng`;
    }
}

['return-fuel-surcharge', 'return-time-surcharge', 'return-surcharge'].forEach(id => {
    document.getElementById(id)?.addEventListener('input', calculateLiveFinalBilling);
});

document.getElementById('return-form')?.addEventListener('submit', function(e) {
    e.preventDefault();
    const tid = getTenantIdOrThrow();
    const id = document.getElementById('return-booking-id').value;
    const carId = document.getElementById('return-car-id').value;
    const finalOdo = Number(document.getElementById('return-odometer').value);
    const startOdo = Number(document.getElementById('return-start-odo').value);

    const fuelSurcharge = getRawNumber(document.getElementById('return-fuel-surcharge').value);
    const timeSurcharge = getRawNumber(document.getElementById('return-time-surcharge').value);
    const otherSurcharge = getRawNumber(document.getElementById('return-surcharge').value);
    const paymentMethod = document.getElementById('return-payment-method')?.value || 'CASH';
    const notes = document.getElementById('return-notes').value.trim();

    if (finalOdo < startOdo) {
        alert("Số Odo lúc trả không thể nhỏ hơn số Odo lúc giao xe!");
        return;
    }

    const bk = localBookingsData[id];
    if (!bk) {
        alert("Không tìm thấy dữ liệu hợp đồng!");
        return;
    }

    const totalSurcharge = fuelSurcharge + timeSurcharge + otherSurcharge;
    const totalPayable = activeBaseAmount + totalSurcharge;
    const finalCollected = totalPayable - activeDepositAmount;

    const historyData = {
        customer_id: bk.customer_id,
        customer_name: bk.customer_name,
        car_id: bk.car_id,
        start_date: bk.start_date,
        end_date: bk.end_date,
        start_odometer: startOdo,
        end_odometer: finalOdo,
        total_amount: bk.total_amount,
        deposit_amount: activeDepositAmount,
        surcharge_amount: totalSurcharge,
        final_collected: totalPayable,
        return_notes: notes || "Xe bình thường",
        completed_at: new Date().toISOString()
    };

    const updates = {
        [tPath(`history/${id}`, tid)]: historyData,
        [tPath(`cars/${carId}/status`, tid)]: 'available',
        [tPath(`cars/${carId}/odometer`, tid)]: finalOdo,
        [tPath(`bookings/${id}`, tid)]: null
    };

    if (finalCollected > 0) {
        const cashflowId = "CF" + Date.now();
        updates[tPath(`cashflow/${cashflowId}`, tid)] = {
            type: "INCOME",
            amount: finalCollected,
            method: paymentMethod,
            note: `Quyết toán trả xe HĐ ${id} (${bk.customer_name}) - Thu thêm (Đã trừ cọc ${activeDepositAmount.toLocaleString('vi-VN')}đ)`,
            created_at: new Date().toISOString()
        };
    }

    update(ref(db), updates).then(() => {
        recordAuditLog("COMPLETE", id, `Kết thúc HĐ ${id} (Xe ${carId}). Đã trừ cọc: ${activeDepositAmount.toLocaleString('vi-VN')} đ. Thu thêm: ${Math.max(0, finalCollected).toLocaleString('vi-VN')} đ`);
        const tgMsg = `🏁 <b>KẾT THÚC HỢP ĐỒNG [${id}] (${tid})</b>\n🛵 Xe: <b>${escapeHtml(carId)}</b>\n👤 Khách: <b>${escapeHtml(bk.customer_name)}</b>\n💰 Tổng phí: <b>${totalPayable.toLocaleString('vi-VN')} đ</b>\n💳 Đã trừ cọc: <b>${activeDepositAmount.toLocaleString('vi-VN')} đ</b>\n💵 Thực thu thêm: <b>${(finalCollected > 0 ? finalCollected : 0).toLocaleString('vi-VN')} đ</b>`;
        if (localSettingsData.notify_return !== false) window.sendTelegramNotification(tgMsg);
        alert("Đã quyết toán trả xe, trừ cọc thành công và cập nhật sổ quỹ!");
        closeReturnModal();
        switchTab('dashboard');
    }).catch(err => alert("Lỗi khi kết thúc hợp đồng: " + err.message));
});

// ==========================================
// 16. ĐỔI XE GIỮA CHỪNG
// ==========================================
window.openChangeCarModal = function(bookingId) {
    const bk = localBookingsData[bookingId];
    if (!bk) return;

    document.getElementById('change-booking-id').value = bookingId;
    document.getElementById('change-car-hd-title').innerText = "Mã HĐ: " + bookingId;
    document.getElementById('cc-view-cust').innerText = bk.customer_name || 'Khách lẻ';
    document.getElementById('cc-view-oldcar').innerText = bk.car_id || '--';

    document.getElementById('cc-car-search').value = '';
    document.getElementById('cc-selected-car-id').value = '';
    document.getElementById('cc-reason').value = '';

    document.getElementById('change-car-modal')?.classList.remove('hidden');
};

window.closeChangeCarModal = function() {
    document.getElementById('change-car-modal')?.classList.add('hidden');
};

const ccSearchInput = document.getElementById('cc-car-search');
const ccDropdown = document.getElementById('cc-car-dropdown');

function showChangeCarSuggestions() {
    if (!ccSearchInput || !ccDropdown) return;
    const keyword = ccSearchInput.value.toLowerCase().trim();
    ccDropdown.innerHTML = '';
    let found = false;

    Object.keys(localCarsData).forEach(carId => {
        const car = localCarsData[carId];
        if ((car.status || '').toLowerCase() === 'available') {
            if (keyword === '' || carId.toLowerCase().includes(keyword) || (car.name || '').toLowerCase().includes(keyword)) {
                found = true;
                const item = document.createElement('div');
                item.className = "p-2.5 hover:bg-emerald-50 cursor-pointer flex justify-between items-center text-xs border-b border-slate-100 bg-white";
                item.innerHTML = `
                    <div><b class="text-slate-900">${escapeHtml(carId)}</b> - <span class="text-slate-600">${escapeHtml(car.name || '')}</span></div>
                    <span class="text-[10px] px-2 py-0.5 rounded font-bold bg-emerald-100 text-emerald-700">Sẵn sàng</span>`;

                item.addEventListener('click', function(e) {
                    e.stopPropagation();
                    ccSearchInput.value = `${carId} - ${car.name || ''}`;
                    document.getElementById('cc-selected-car-id').value = carId;
                    ccDropdown.classList.add('hidden');
                    ccDropdown.style.display = 'none';
                });
                ccDropdown.appendChild(item);
            }
        }
    });

    if (found) {
        ccDropdown.classList.remove('hidden');
        ccDropdown.style.display = 'block';
    } else {
        ccDropdown.innerHTML = `<div class="p-2.5 text-slate-400 text-xs italic">Không tìm thấy xe sẵn sàng phù hợp</div>`;
        ccDropdown.classList.remove('hidden');
        ccDropdown.style.display = 'block';
    }
}

if (ccSearchInput && ccDropdown) {
    ccSearchInput.addEventListener('input', showChangeCarSuggestions);
    ccSearchInput.addEventListener('focus', showChangeCarSuggestions);
    ccSearchInput.addEventListener('click', function(e) {
        e.stopPropagation();
        showChangeCarSuggestions();
    });
}

document.getElementById('change-car-form')?.addEventListener('submit', function(e) {
    e.preventDefault();
    const tid = getTenantIdOrThrow();
    const bookingId = document.getElementById('change-booking-id').value;
    const newCarId = document.getElementById('cc-selected-car-id').value;
    const oldCarStatusAction = document.getElementById('cc-old-car-status').value;
    const reason = document.getElementById('cc-reason').value.trim();

    if (!bookingId || !localBookingsData[bookingId]) return;
    if (!newCarId) {
        alert("Vui lòng chọn xe thay thế mới từ danh sách!");
        return;
    }

    const bk = localBookingsData[bookingId];
    const oldCarId = bk.car_id;
    if (oldCarId === newCarId) {
        alert("Xe thay thế mới phải khác với xe cũ đang bị sự cố!");
        return;
    }

    const updates = {
        [tPath(`bookings/${bookingId}/car_id`, tid)]: newCarId,
        [tPath(`cars/${oldCarId}/status`, tid)]: oldCarStatusAction,
        [tPath(`cars/${newCarId}/status`, tid)]: 'rented'
    };

    update(ref(db), updates).then(() => {
        recordAuditLog("UPDATE", bookingId, `Đổi xe giữa chừng cho HĐ ${bookingId}. Đổi từ xe ${oldCarId} sang xe mới ${newCarId}. Lý do: ${reason}`);
        const tgMsg = `🔄 <b>ĐỔI XE DO SỰ CỐ [${bookingId}] (${tid})</b>\n👤 Khách: <b>${escapeHtml(bk.customer_name)}</b>\n❌ Xe cũ: <b>${escapeHtml(oldCarId)}</b>\n✨ Xe mới: <b>${escapeHtml(newCarId)}</b>\n📝 Lý do: ${escapeHtml(reason)}`;
        if (localSettingsData.notify_dispatch !== false) window.sendTelegramNotification(tgMsg);
        alert(`Đã đổi xe thành công từ ${oldCarId} sang ${newCarId}!`);
        closeChangeCarModal();
    }).catch(err => alert("Lỗi khi đổi xe: " + err.message));
});

// ==========================================
// 17. BẢO DƯỠNG & XUẤT PDF HỢP ĐỒNG
// ==========================================
window.openMaintenanceModal = function() {
    const form = document.getElementById('maintenance-form');
    if (form) form.reset();

    const selectCar = document.getElementById('maint-car-id');
    if (selectCar) {
        selectCar.innerHTML = '<option value="">-- Chọn biển số xe --</option>';
        Object.keys(localCarsData).forEach(carId => {
            const car = localCarsData[carId];
            selectCar.innerHTML += `<option value="${escapeHtml(carId)}">${escapeHtml(carId)} - ${escapeHtml(car.name || '')} (Odo: ${car.odometer || 0} km)</option>`;
        });

        if (!maintenanceCarChangeBound) {
            maintenanceCarChangeBound = true;
            selectCar.addEventListener('change', function() {
                const car = localCarsData[this.value];
                if (!car) return;
                const currentOdo = Number(car.odometer || 0);
                const kmInput = document.getElementById('maint-km');
                const nextKmInput = document.getElementById('maint-next-km');
                if (kmInput) kmInput.value = currentOdo;
                if (nextKmInput) nextKmInput.value = currentOdo + 2000;
            });
        }
    }

    document.getElementById('maintenance-modal')?.classList.remove('hidden');
};

window.closeMaintenanceModal = function() {
    document.getElementById('maintenance-modal')?.classList.add('hidden');
};

document.getElementById('maintenance-form')?.addEventListener('submit', function(e) {
    e.preventDefault();
    const tid = getTenantIdOrThrow();
    const carId = document.getElementById('maint-car-id').value;
    const maintType = document.getElementById('maint-type').value;
    const cost = getRawNumber(document.getElementById('maint-cost').value);
    const km = Number(document.getElementById('maint-km').value) || 0;
    const nextKm = Number(document.getElementById('maint-next-km').value) || (km + 2000);
    const note = document.getElementById('maint-note').value.trim();

    if (!carId) {
        alert("Vui lòng chọn xe cần bảo dưỡng!");
        return;
    }

    const maintId = "MAINT" + Date.now();
    const cashflowId = "CF" + Date.now();
    const updates = {
        [tPath(`cars/${carId}/odometer`, tid)]: km,
        [tPath(`maintenance_logs/${maintId}`, tid)]: {
            car_id: carId,
            type: maintType,
            cost,
            odometer: km,
            note: note || "Bảo dưỡng định kỳ/sửa chữa",
            created_at: new Date().toISOString()
        }
    };

    if (maintType === 'OIL') {
        updates[tPath(`cars/${carId}/last_oil_km`, tid)] = km;
        updates[tPath(`cars/${carId}/next_oil_km`, tid)] = nextKm;
    }

    if (cost > 0) {
        updates[tPath(`cashflow/${cashflowId}`, tid)] = {
            type: "EXPENSE",
            amount: cost,
            method: "CASH",
            note: `Chi phí bảo dưỡng xe ${carId} (${maintType}): ${note || 'Sửa chữa bến bãi'}`,
            created_at: new Date().toISOString()
        };
    }

    update(ref(db), updates).then(() => {
        recordAuditLog("CREATE", maintId, `Tạo phiếu bảo dưỡng xe ${carId}. Chi phí: ${cost.toLocaleString('vi-VN')} đ`);
        const tgMsg = `🛠️ <b>PHIẾU BẢO DƯỠNG MỚI [${escapeHtml(carId)}] (${tid})</b>\n⚙️ Hạng mục: <b>${escapeHtml(maintType)}</b>\n💰 Chi phí: <b>${cost.toLocaleString('vi-VN')} đ</b>\n📝 Nội dung: ${escapeHtml(note || '--')}`;
        if (localSettingsData.notify_dispatch !== false) window.sendTelegramNotification(tgMsg);
        alert("Đã tạo phiếu bảo dưỡng thành công và ghi nhận vào sổ chi!");
        closeMaintenanceModal();
    }).catch(err => alert("Lỗi khi lưu bảo dưỡng: " + err.message));
});

window.exportContractPDF = function(bookingId) {
    const bk = localBookingsData[bookingId] || localHistoryData[bookingId];
    if (!bk || typeof html2pdf === 'undefined') {
        alert("Không tìm thấy thông tin hợp đồng hoặc thư viện PDF!");
        return;
    }

    const printContainer = document.createElement('div');
    printContainer.style.padding = "20px";
    printContainer.style.fontFamily = "Arial, sans-serif";
    printContainer.style.color = "#000";
    printContainer.style.background = "#fff";

    printContainer.innerHTML = `
        <div style="text-align: center; margin-bottom: 20px;">
            <h2 style="margin: 0; text-transform: uppercase;">Cộng Hòa Xã Hội Chủ Nghĩa Việt Nam</h2>
            <p style="margin: 2px 0; font-weight: bold;">Độc lập - Tự do - Hạnh phúc</p>
            <hr style="width: 200px; margin: 10px auto; border: 1px solid #000;">
            <h1 style="margin: 15px 0 5px 0; font-size: 20px;">HỢP ĐỒNG THUÊ XE MÁY</h1>
            <p style="margin: 0; font-size: 12px; color: #555;">Mã hợp đồng: <b>${escapeHtml(bookingId)}</b> • Mã KH: <b>${escapeHtml(currentTenantId || '--')}</b></p>
        </div>
        <div style="margin-bottom: 15px; font-size: 13px; line-height: 1.6;">
            <p><b>1. Bên cho thuê (Bên A):</b> QUẢN LÝ CHO THUÊ XE MÁY</p>
            <p><b>2. Bên thuê xe (Bên B):</b> ${escapeHtml(bk.customer_name || 'Khách hàng')}</p>
            <p><b>- Số CCCD / SĐT:</b> ${escapeHtml(bk.customer_id || '--')} / ${escapeHtml(localCustomersData[bk.customer_id]?.phone || '--')}</p>
        </div>
        <div style="margin-bottom: 15px; font-size: 13px; line-height: 1.6;">
            <p><b>3. Thông tin xe cho thuê:</b></p>
            <ul>
                <li>Biển số xe: <b>${escapeHtml(bk.car_id)}</b></li>
                <li>Odo bàn giao: ${Number(bk.start_odometer || 0)} Km</li>
                <li>Thời gian nhận xe: ${bk.start_date ? new Date(bk.start_date).toLocaleString('vi-VN') : '--'}</li>
                <li>Thời gian trả dự kiến: ${bk.end_date ? new Date(bk.end_date).toLocaleString('vi-VN') : '--'}</li>
            </ul>
        </div>
        <div style="margin-bottom: 25px; font-size: 13px; line-height: 1.6;">
            <p><b>4. Chi phí thanh toán & Đặt cọc:</b></p>
            <ul>
                <li>Tổng giá trị hợp đồng: <b>${Number(bk.total_amount || 0).toLocaleString('vi-VN')} đ</b></li>
                <li>Tiền đặt cọc giữ xe: <b>${Number(bk.deposit_amount || 0).toLocaleString('vi-VN')} đ</b></li>
            </ul>
        </div>
        <div style="display: flex; justify-content: space-between; margin-top: 40px; font-size: 13px; text-align: center;">
            <div><p style="font-weight: bold; margin-bottom: 60px;">ĐẠI DIỆN BÊN A</p><p>(Ký và ghi rõ họ tên)</p></div>
            <div><p style="font-weight: bold; margin-bottom: 60px;">BÊN THUÊ XE (BÊN B)</p><p>(Ký và ghi rõ họ tên)</p></div>
        </div>
    `;

    document.body.appendChild(printContainer);
    const opt = {
        margin: 0.4,
        filename: `HopDong_${bookingId}_${new Date().toISOString().split('T')[0]}.pdf`,
        image: { type: 'jpeg', quality: 0.98 },
        html2canvas: { scale: 2 },
        jsPDF: { unit: 'in', format: 'a4', orientation: 'portrait' }
    };

    html2pdf().set(opt).from(printContainer).save()
        .finally(() => document.body.removeChild(printContainer));
};

// ==========================================
// 18. BẢN QUYỀN, CHỐNG LÙI GIỜ & QR XE
// ==========================================
function getOrCreateDeviceId() {
    let deviceId = localStorage.getItem('motorent_device_uuid');
    if (!deviceId) {
        deviceId = 'DEV-' + Math.random().toString(36).substring(2, 10).toUpperCase() + '-' + Date.now().toString(36).toUpperCase();
        localStorage.setItem('motorent_device_uuid', deviceId);
    }
    return deviceId;
}

function bindLicenseListener(savedKey) {
    if (licenseUnsubscriber) {
        try { licenseUnsubscriber(); } catch (_) {}
        licenseUnsubscriber = null;
    }

    const licenseModal = document.getElementById('license-check-modal');
    const deviceId = getOrCreateDeviceId();

    licenseUnsubscriber = onValue(ref(db, `licenses/${savedKey}`), async (snapshot) => {
        const licData = snapshot.val();
        const now = new Date();

        if (!licData || licData.is_active === false || new Date(licData.expires_at) < now) {
            localStorage.removeItem('motorent_software_license_key');
            licenseModal?.classList.remove('hidden');
            if (licData && new Date(licData.expires_at) < now) {
                alert("⚠️ Mã bản quyền phần mềm của bạn đã hết hạn sử dụng!");
            }
            return;
        }

        const registeredDevices = licData.devices || {};
        const isThisDeviceRegistered = Object.values(registeredDevices).includes(deviceId);
        if (!isThisDeviceRegistered) {
            alert("⚠️ Thiết bị này đã bị gỡ khỏi danh sách bản quyền bởi quản trị viên! Vui lòng kích hoạt lại.");
            localStorage.removeItem('motorent_software_license_key');
            licenseModal?.classList.remove('hidden');
            return;
        }

        if (licData.tenant_id) {
            const access = await resolveTenantAccess(db, licData.tenant_id);
            currentTenantMode = access.exists ? access.mode : currentTenantMode;
            currentTenantId = setActiveTenantId(licData.tenant_id, currentTenantMode);
            updateTenantHeaderBadge();
            initRealtimeSync();
        }

        const expireDate = new Date(licData.expires_at);
        const daysLeft = Math.ceil((expireDate.getTime() - now.getTime()) / (1000 * 3600 * 24));
        const floatBtn = document.getElementById('license-warning-float-btn');
        if (floatBtn) floatBtn.classList.toggle('hidden', daysLeft > 3);

        licenseModal?.classList.add('hidden');
        updateLicenseInfoUI(licData, savedKey);
    });
}

function checkSoftwareLicense() {
    const savedKey = localStorage.getItem('motorent_software_license_key');
    const licenseModal = document.getElementById('license-check-modal');
    const tenantInput = document.getElementById('activation-tenant-id');
    if (tenantInput && getActiveTenantId()) {
        tenantInput.value = getActiveTenantId();
    }

    if (!savedKey) {
        licenseModal?.classList.remove('hidden');
        return;
    }

    bindLicenseListener(savedKey);
}

window.verifyAndActivateLicense = async function() {
    const tenantInput = normalizeTenantId(document.getElementById('activation-tenant-id')?.value || '');
    const inputKey = document.getElementById('activation-key-input').value.trim().toUpperCase();
    const deviceId = getOrCreateDeviceId();

    if (!inputKey) {
        alert("Vui lòng nhập mã bản quyền!");
        return;
    }

    try {
        const snapshot = await get(ref(db, `licenses/${inputKey}`));
        const licData = snapshot.val();
        if (!licData) return alert("❌ Mã bản quyền không tồn tại trong hệ thống!");
        if (licData.is_active === false) return alert("❌ Mã bản quyền này đã bị khóa!");

        const boundTenantId = normalizeTenantId(licData.tenant_id || tenantInput);
        if (!boundTenantId) {
            return alert("⚠️ Vui lòng nhập Mã Khách Hàng (VD: KH001 hoặc KH0001) để gắn bản quyền!");
        }
        if (licData.tenant_id && tenantInput && normalizeTenantId(licData.tenant_id) !== tenantInput) {
            return alert(`❌ Key này thuộc khách hàng ${licData.tenant_id}, không khớp với ${tenantInput}!`);
        }

        const now = new Date();
        const newKeyExpDate = new Date(licData.expires_at);
        if (newKeyExpDate < now) return alert("❌ Mã bản quyền mới này đã hết hạn sử dụng!");

        const newKeyCreatedDate = licData.created_at ? new Date(licData.created_at) : now;
        const daysToAdd = Math.max(1, Math.ceil((newKeyExpDate.getTime() - newKeyCreatedDate.getTime()) / (1000 * 3600 * 24)));

        const registeredDevices = { ...(licData.devices || {}) };
        if (!Object.values(registeredDevices).includes(deviceId)) {
            if (Object.keys(registeredDevices).length >= Number(licData.max_devices || 1)) {
                return alert(`❌ Gói bản quyền này chỉ cho phép tối đa ${licData.max_devices} máy truy cập đồng thời.`);
            }
            let i = 1;
            while (registeredDevices[`slot_${i}`]) i++;
            registeredDevices[`slot_${i}`] = deviceId;
        }

        let finalExpirationDate = newKeyExpDate;
        const oldSavedKey = localStorage.getItem('motorent_software_license_key');
        if (oldSavedKey && oldSavedKey !== inputKey) {
            const oldSnap = await get(ref(db, `licenses/${oldSavedKey}`));
            const oldData = oldSnap.val();
            if (oldData?.expires_at) {
                const oldExpDate = new Date(oldData.expires_at);
                const baseDate = oldExpDate > now ? oldExpDate : now;
                finalExpirationDate = new Date(baseDate.getTime() + daysToAdd * 24 * 60 * 60 * 1000);
            }
        }

        const access = await resolveTenantAccess(db, boundTenantId);
        const mode = access.exists ? access.mode : "TENANTS";

        await update(ref(db, `licenses/${inputKey}`), {
            tenant_id: boundTenantId,
            devices: registeredDevices,
            expires_at: finalExpirationDate.toISOString()
        });

        await update(ref(db, tenantPath(boundTenantId, 'meta', mode)), {
            tenant_id: boundTenantId,
            license_key: inputKey,
            status: "ACTIVE"
        });

        localStorage.setItem('motorent_software_license_key', inputKey);
        currentTenantMode = mode;
        currentTenantId = setActiveTenantId(boundTenantId, mode);
        updateTenantHeaderBadge();

        document.getElementById('license-check-modal')?.classList.add('hidden');
        alert(`Kích hoạt thành công cho khách hàng ${boundTenantId}! Thời hạn bản quyền đến: ${finalExpirationDate.toLocaleDateString('vi-VN')}`);
        location.reload();
    } catch (err) {
        alert("Lỗi kích hoạt bản quyền: " + err.message);
    }
};

function updateLicenseInfoUI(licData, key) {
    const tenantNode = document.getElementById('info-lic-tenant-id');
    const keyNode = document.getElementById('info-lic-key');
    const packageNode = document.getElementById('info-lic-package');
    const createdNode = document.getElementById('info-lic-created');
    const expiresNode = document.getElementById('info-lic-expires');
    const statusNode = document.getElementById('info-lic-status');
    if (!keyNode) return;

    if (!licData) {
        keyNode.innerText = "Chưa kích hoạt";
        return;
    }

    const now = new Date();
    const expDate = new Date(licData.expires_at);
    const isExpired = expDate < now;
    const daysLeft = Math.ceil((expDate.getTime() - now.getTime()) / (1000 * 3600 * 24));

    if (tenantNode) tenantNode.innerText = licData.tenant_id || currentTenantId || '--';
    keyNode.innerText = key;
    packageNode.innerText = `Gói ${licData.max_devices} Máy (Khách: ${licData.client_name || 'Đại lý'})`;
    createdNode.innerText = licData.created_at ? new Date(licData.created_at).toLocaleDateString('vi-VN') : '--';
    expiresNode.innerText = `${expDate.toLocaleDateString('vi-VN')} (Còn lại: ${isExpired ? 'Đã hết hạn' : daysLeft + ' ngày'})`;
    statusNode.innerHTML = isExpired
        ? '<span class="text-rose-600">Đã hết hạn</span>'
        : '<span class="text-emerald-600">Đang hoạt động tốt</span>';
}

window.handleLogoutLicense = function() {
    if (confirm("Bạn có chắc chắn muốn ngắt kết nối mã bản quyền hiện tại trên thiết bị này không?")) {
        localStorage.removeItem('motorent_software_license_key');
        clearActiveTenantId();
        location.reload();
    }
};

function checkSystemTimeTampering() {
    const lastTimeKey = 'motorent_last_verified_timestamp';
    const currentDeviceTime = new Date().getTime();
    const savedLastTime = localStorage.getItem(lastTimeKey);

    if (savedLastTime) {
        const lastTime = parseInt(savedLastTime, 10);
        if (currentDeviceTime < (lastTime - 3600000)) {
            alert("⚠️ CẢNH BÁO BẢO MẬT:\nPhát hiện đồng hồ hệ thống máy tính đã bị chỉnh lùi thời gian để trục lợi bản quyền! Phần mềm sẽ khóa lại để bảo vệ.");
            localStorage.removeItem('motorent_software_license_key');
            localStorage.removeItem(lastTimeKey);
            location.reload();
            return false;
        }
    }

    if (!savedLastTime || currentDeviceTime > parseInt(savedLastTime, 10)) {
        localStorage.setItem(lastTimeKey, currentDeviceTime.toString());
    }
    return true;
}

let currentQrCarId = '';

window.openCarQrModal = function(carId) {
    currentQrCarId = carId;
    document.getElementById('qr-modal-car-id').innerText = carId;

    const qrContainer = document.getElementById('car-qrcode-container');
    if (qrContainer && typeof QRCode !== 'undefined') {
        qrContainer.innerHTML = '';
        new QRCode(qrContainer, {
            text: carId,
            width: 180,
            height: 180,
            colorDark: "#000000",
            colorLight: "#ffffff",
            correctLevel: QRCode.CorrectLevel.H
        });
    }

    document.getElementById('car-qrcode-modal')?.classList.remove('hidden');
};

window.closeCarQrModal = function() {
    document.getElementById('car-qrcode-modal')?.classList.add('hidden');
};

window.downloadCarQrCode = function() {
    const qrContainer = document.getElementById('car-qrcode-container');
    const imgTag = qrContainer?.querySelector('img');
    const canvasTag = qrContainer?.querySelector('canvas');
    const imageUrl = imgTag?.src || canvasTag?.toDataURL("image/png") || '';

    if (!imageUrl) {
        alert("Không thể khởi tạo ảnh QR code!");
        return;
    }

    const link = document.createElement('a');
    link.href = imageUrl;
    link.download = `QRCode_Xe_${currentQrCarId}.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
};

window.clearAllAuditLogs = function() {
    if (getEffectiveRole() !== 'ADMIN') {
        alert("Chỉ tài khoản Admin mới có quyền xóa toàn bộ nhật ký hệ thống!");
        return;
    }

    if (confirm("⚠️ CẢNH BÁO: Bạn có chắc chắn muốn xóa TOÀN BỘ lịch sử nhật ký thay đổi (Audit Logs) không? Thao tác này không thể hoàn tác!")) {
        const passwordConfirm = prompt("Nhập mật khẩu tài khoản của bạn để xác nhận xóa toàn bộ logs:");
        if (passwordConfirm === currentLoggedUser?.password) {
            remove(tRef('audit_logs'))
                .then(() => {
                    alert("Đã dọn dẹp sạch sẽ toàn bộ nhật ký hệ thống!");
                    closeAuditLogsModal();
                })
                .catch(err => alert("Lỗi khi xóa nhật ký: " + err.message));
        } else if (passwordConfirm !== null) {
            alert("Mật khẩu xác nhận không chính xác!");
        }
    }
};

function ensureDefaultAdminAccount(tenantId = currentTenantId, mode = currentTenantMode) {
    const tid = normalizeTenantId(tenantId);
    if (!tid) return;

    const defaultAdminRef = ref(db, tenantPath(tid, 'staff/admin', mode));
    get(defaultAdminRef).then((snapshot) => {
        if (!snapshot.exists()) {
            set(defaultAdminRef, {
                tenant_id: tid,
                phone: "admin",
                fullname: `Quản Trị Viên (${tid})`,
                password: "777999",
                role: "ADMIN",
                status: "ACTIVE",
                permissions: ["dashboard", "cars", "bookings", "customers", "maintenance", "finance", "reports", "staff", "settings", "history", "license"]
            }).catch(err => console.log("Không thể tạo tài khoản admin mặc định: ", err));
        }
    }).catch(err => console.log("Lỗi kết nối kiểm tra admin: ", err));
}

function formatMoneyString(val) {
    return String(val ?? '').replace(/\D/g, "").replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

function getRawNumber(str) {
    return !str ? 0 : Number(str.toString().replace(/\./g, ""));
}

document.addEventListener('input', function(e) {
    if (e.target?.classList?.contains('money-input')) {
        e.target.value = formatMoneyString(e.target.value);
    }
});

document.addEventListener('DOMContentLoaded', function() {
    updateTenantHeaderBadge();

    if (typeof PullToRefresh !== 'undefined') {
        PullToRefresh.init({
            mainElement: 'body',
            instructionsPullToRefresh: 'Kéo xuống để làm mới ứng dụng...',
            instructionsReleaseToRefresh: 'Thả tay để tải lại dữ liệu...',
            instructionsRefreshing: 'Đang cập nhật dữ liệu mới...',
            colorTheme: 'light',
            bg: '#10b981',
            iconColor: '#ffffff',
            textColor: '#ffffff',
            distThreshold: 60,
            onRefresh() {
                return new Promise((resolve) => {
                    initRealtimeSync();
                    setTimeout(resolve, 1000);
                });
            }
        });
    }

    const savedKey = localStorage.getItem('motorent_software_license_key');
    if (savedKey) {
        onValue(ref(db, `licenses/${savedKey}`), (snapshot) => {
            updateLicenseInfoUI(snapshot.val(), savedKey);
        });
    }
});

setTimeout(() => {
    checkAuthSession();
}, 300);

setTimeout(() => {
    if (checkSystemTimeTampering()) checkSoftwareLicense();
}, 450);

setInterval(() => {
    checkSystemTimeTampering();
}, 30 * 60 * 1000);
