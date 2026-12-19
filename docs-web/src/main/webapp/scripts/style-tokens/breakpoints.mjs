// The viewport widths a media query may test.
//
// `var()` does not work in a media condition, so breakpoints cannot be tokens in the
// stylesheet. This list takes their place: a query names one of these pairs literally, and
// the lint rejects any other. Prefer a pair that exists over adding one.
export const BREAKPOINTS = [
  { name: 'phone-small', feature: 'max-width', width: '479px' },
  { name: 'phone', feature: 'max-width', width: '639px' },
  { name: 'phone-inclusive', feature: 'max-width', width: '640px' },
  { name: 'above-phone', feature: 'min-width', width: '601px' },
  { name: 'form-narrow', feature: 'max-width', width: '720px' },
  { name: 'tablet', feature: 'max-width', width: '768px' },
  { name: 'tablet-wide', feature: 'max-width', width: '899px' },
  { name: 'two-column', feature: 'min-width', width: '960px' },
  { name: 'below-desktop', feature: 'max-width', width: '1023px' },
  { name: 'below-desktop-inclusive', feature: 'max-width', width: '1024px' },
  { name: 'desktop', feature: 'min-width', width: '1024px' },
]
