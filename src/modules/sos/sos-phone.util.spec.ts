import { dialablePhone, maskPhone, phoneKey } from './sos-phone.util';

describe('SOS phone helpers', () => {
  it('treats +84, 84 and a local 0 number as the same line', () => {
    expect(phoneKey('+84912345678')).toBe('84912345678');
    expect(phoneKey('84912345678')).toBe('84912345678');
    expect(phoneKey('0912 345 678')).toBe('84912345678');
    expect(dialablePhone('0912345678')).toBe('+84912345678');
  });

  it('rejects numbers that cannot be dialled', () => {
    expect(phoneKey(null)).toBeNull();
    expect(phoneKey('12345')).toBeNull();
    expect(phoneKey('+0123456789')).toBeNull();
  });

  it('masks all but the last 3 digits', () => {
    expect(maskPhone('+84912345678')).toBe('********678');
  });
});
