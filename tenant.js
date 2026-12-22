import { ref, get, set, child } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-database.js";

const TENANT_STORAGE_KEY = "motorent_active_tenant_id";
const TENANT_MODE_KEY = "motorent_active_tenant_mode"; // "TENANTS" | "LEGACY"

export function normalizeTenantId(raw = "") {
  return String(raw)
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, "");
}

export async function generateNextTenantId(db, prefix = "KH") {
  const snap = await get(ref(db, "tenants"));
  const data = snap.val() || {};
  let maxNum = 0;

  Object.keys(data).forEach((code) => {
    const match = code.match(new RegExp(`^${prefix}(\\d+)$`, "i"));
    if (match) {
      const n = parseInt(match[1], 10);
      if (n > maxNum) maxNum = n;
    }
  });

  const nextNum = String(maxNum + 1).padStart(4, "0");
  return `${prefix}${nextNum}`;
}

export async function createTenantRecord(db, { tenantId, name, phone = "", plan = "PRO", licenseKey = "" }) {
  const cleanId = normalizeTenantId(tenantId) || (await generateNextTenantId(db));
  if (!name || !name.trim()) {
    throw new Error("Tên khách hàng / bãi xe không được để trống.");
  }

  const tenantRef = ref(db, `tenants/${cleanId}`);
  const exists = await get(child(tenantRef, "meta"));
  if (exists.exists()) {
    throw new Error(`Mã khách hàng ${cleanId} đã tồn tại.`);
  }

  const now = new Date().toISOString();
  await set(ref(db, `tenants/${cleanId}/meta`), {
    tenant_id: cleanId,
    name: name.trim(),
    phone: phone.trim(),
    plan,
    license_key: licenseKey.trim().toUpperCase(),
    status: "ACTIVE",
    created_at: now
  });

  return cleanId;
}

export function setActiveTenantId(tenantId, mode = "TENANTS") {
  const cleanId = normalizeTenantId(tenantId);
  if (cleanId) {
    localStorage.setItem(TENANT_STORAGE_KEY, cleanId);
    localStorage.setItem(TENANT_MODE_KEY, mode === "LEGACY" ? "LEGACY" : "TENANTS");
  }
  return cleanId;
}

export function getActiveTenantId() {
  return normalizeTenantId(localStorage.getItem(TENANT_STORAGE_KEY) || "");
}

export function getActiveTenantMode() {
  const m = (localStorage.getItem(TENANT_MODE_KEY) || "TENANTS").toUpperCase();
  return m === "LEGACY" ? "LEGACY" : "TENANTS";
}

export function clearActiveTenantId() {
  localStorage.removeItem(TENANT_STORAGE_KEY);
  localStorage.removeItem(TENANT_MODE_KEY);
}

/**
 * Resolve đường dẫn Realtime Database cho tenant:
 * - mode === "LEGACY": dùng nhánh gốc viết thường (ví dụ: kh001/cars)
 * - mode === "TENANTS": dùng chuẩn multi-tenant (ví dụ: tenants/KH001/cars)
 */
export function tenantPath(tenantId, subPath, mode = getActiveTenantMode()) {
  const cleanId = normalizeTenantId(tenantId);
  if (!cleanId) throw new Error("Chưa xác định Mã Khách Hàng (tenant_id).");
  const cleanSub = String(subPath || "").replace(/^\/+/, "");
  if (mode === "LEGACY") {
    return `${cleanId.toLowerCase()}/${cleanSub}`;
  }
  return `tenants/${cleanId}/${cleanSub}`;
}

/**
 * Kiểm tra tenant tồn tại ở nhánh chuẩn tenants/{ID}/meta
 * hoặc nhánh cũ {id}/meta hoặc {id}/staff (như kh001/staff).
 */
export async function resolveTenantAccess(db, rawTenantId) {
  const tenantId = normalizeTenantId(rawTenantId);
  if (!tenantId) {
    return { exists: false, tenantId: "", mode: "TENANTS", meta: null };
  }

  // 1) Ưu tiên chuẩn tenants/{TENANT_ID}/meta
  const metaSnap = await get(ref(db, `tenants/${tenantId}/meta`));
  if (metaSnap.exists()) {
    return {
      exists: true,
      tenantId,
      mode: "TENANTS",
      meta: metaSnap.val() || {}
    };
  }

  // 2) Fallback nhánh cũ viết thường ở root (ví dụ kh001/...)
  const lowerId = tenantId.toLowerCase();
  const legacyMetaSnap = await get(ref(db, `${lowerId}/meta`));
  if (legacyMetaSnap.exists()) {
    return {
      exists: true,
      tenantId,
      mode: "LEGACY",
      meta: legacyMetaSnap.val() || {}
    };
  }

  const legacyStaffSnap = await get(ref(db, `${lowerId}/staff`));
  if (legacyStaffSnap.exists()) {
    return {
      exists: true,
      tenantId,
      mode: "LEGACY",
      meta: { tenant_id: tenantId, status: "ACTIVE", legacy_root: lowerId }
    };
  }

  // 3) Fallback: tìm trong licenses/ theo tenant_id hoặc client_name (đồng bộ với activekey.html)
  const licSnap = await get(ref(db, "licenses"));
  if (licSnap.exists()) {
    const licenses = licSnap.val() || {};
    const matchedEntry = Object.entries(licenses).find(([, lic]) => {
      if (!lic || typeof lic !== "object") return false;
      const licTid = normalizeTenantId(lic.tenant_id || "");
      const licClient = normalizeTenantId(lic.client_name || "");
      return licTid === tenantId || licClient === tenantId;
    });

    if (matchedEntry) {
      const [licenseKey, lic] = matchedEntry;
      const meta = {
        tenant_id: tenantId,
        name: lic.client_name || tenantId,
        license_key: licenseKey,
        status: lic.is_active === false ? "LOCKED" : "ACTIVE",
        created_at: lic.created_at || new Date().toISOString()
      };
      // Tự động khởi tạo nhánh chuẩn tenants/{TENANT_ID}/meta để các lần sau truy cập trực tiếp
      await set(ref(db, `tenants/${tenantId}/meta`), meta);
      return {
        exists: true,
        tenantId,
        mode: "TENANTS",
        meta
      };
    }
  }

  return { exists: false, tenantId, mode: "TENANTS", meta: null };
}
