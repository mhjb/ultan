export function digitsOnlyIsbn(value: string): string {
  return value.replace(/[^0-9Xx]/g, "").toUpperCase();
}

export function isIsbn(value: string): boolean {
  const digits = digitsOnlyIsbn(value);
  return (digits.length === 10 || digits.length === 13) && isbnCheck(digits);
}

function isbnCheck(isbn: string): boolean {
  if (isbn.length === 13) return isbn13CheckDigit(isbn.slice(0, 12)) === isbn[12];
  if (isbn.length === 10) return isbn10CheckDigit(isbn.slice(0, 9)) === isbn[9];
  return false;
}

export function isbn13CheckDigit(twelve: string): string {
  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    sum += Number(twelve[i]) * (i % 2 === 0 ? 1 : 3);
  }
  return String((10 - (sum % 10)) % 10);
}

export function isbn10CheckDigit(nine: string): string {
  let sum = 0;
  for (let i = 0; i < 9; i += 1) sum += Number(nine[i]) * (10 - i);
  const check = (11 - (sum % 11)) % 11;
  return check === 10 ? "X" : String(check);
}

export function isbn10To13(isbn10: string): string {
  const digits = digitsOnlyIsbn(isbn10);
  const body = `978${digits.slice(0, 9)}`;
  return body + isbn13CheckDigit(body);
}

export function isbn13To10(isbn13: string): string | null {
  const digits = digitsOnlyIsbn(isbn13);
  if (!digits.startsWith("978")) return null;
  const body = digits.slice(3, 12);
  return body + isbn10CheckDigit(body);
}

/** Both hyphen-free forms, when a 10-digit form exists. */
export function isbnIndexForms(value: string): string[] {
  const digits = digitsOnlyIsbn(value);
  if (!isIsbn(digits)) return [];
  if (digits.length === 10) return [digits, isbn10To13(digits)];
  const ten = isbn13To10(digits);
  return ten ? [ten, digits] : [digits];
}
