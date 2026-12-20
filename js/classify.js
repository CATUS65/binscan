// Barcode classification and normalization.
// kind: 'product' (UPC/EAN/ISBN -> price lookup), 'amazon' (FNSKU X00…, LPN… -> no price), 'other' (ignored)

export function gtinCheckOk(digits) {
  if (!/^\d{8}$|^\d{12,14}$/.test(digits)) return false;
  const arr = digits.split('').map(Number);
  const check = arr.pop();
  let sum = 0;
  arr.reverse().forEach((d, i) => { sum += d * (i % 2 === 0 ? 3 : 1); });
  return (10 - (sum % 10)) % 10 === check;
}

// UPC-E (8 digits incl. number system + check) -> UPC-A (12 digits)
export function upcEtoA(e) {
  if (!/^[01]\d{7}$/.test(e)) return null;
  const ns = e[0], d = e.slice(1, 7), chk = e[7];
  const last = d[5];
  let m;
  if ('012'.includes(last)) m = d.slice(0, 2) + last + '0000' + d.slice(2, 5);
  else if (last === '3') m = d.slice(0, 3) + '00000' + d.slice(3, 5);
  else if (last === '4') m = d.slice(0, 4) + '00000' + d[4];
  else m = d.slice(0, 5) + '0000' + last;
  return ns + m + chk;
}

// Canonical key: 12-digit UPC-A when possible, else EAN-13 / EAN-8.
export function normalizeGtin(digits) {
  if (digits.length === 14 && digits[0] === '0') digits = digits.slice(1);
  if (digits.length === 13 && digits[0] === '0') digits = digits.slice(1);
  return digits;
}

export function classify(text, format = '') {
  const raw = String(text || '').trim();
  const f = String(format).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const up = raw.toUpperCase();

  // Amazon labels
  if (/^X00[A-Z0-9]{7}$/.test(up)) return { kind: 'amazon', code: up, label: 'FNSKU', raw };
  if (/^LPN[A-Z0-9]{6,}$/.test(up)) return { kind: 'amazon', code: up, label: 'LPN', raw };
  if (/^B0[A-Z0-9]{8}$/.test(up) && /[A-Z]/.test(up.slice(2))) return { kind: 'amazon', code: up, label: 'ASIN', raw };

  let digits = raw.replace(/\s/g, '');
  if (f === 'UPCE' && digits.length === 8) {
    const a = upcEtoA(digits);
    if (a) digits = a;
  }
  if (/^\d+$/.test(digits) && gtinCheckOk(digits)) {
    const code = normalizeGtin(digits);
    const label = (code.length === 13 && /^97[89]/.test(code)) ? 'ISBN'
      : code.length === 12 ? 'UPC' : code.length === 8 ? 'EAN-8' : code.length === 14 ? 'GTIN-14' : 'EAN';
    return { kind: 'product', code, label, raw };
  }
  return { kind: 'other', code: up, label: f || 'OTRO', raw };
}
