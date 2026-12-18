// رابط خادم ظرف على Cloudflare
window.ZARF_API = 'https://zarf.varux.workers.dev/';

// روابط الدفع من Stripe لكل باقة. ضع الرابط بين علامتي التنصيص.
// إن بقي الرابط فارغاً، يُحفظ الطلب ويظهر للزبون أننا سنراسله على واتساب.
window.ZARF_PAY = {
  'occ:الأساسية': 'https://buy.stripe.com/5kQ00j9gQ4Rh5J3d7R4Ni0d',
  'occ:المميزة': 'https://buy.stripe.com/9B6aEXgJigzZgnH1p94Ni0e',
  'occ:الفاخرة': 'https://buy.stripe.com/cNi8wPgJi0B1b3n4Bl4Ni0f',
  'biz:الأساسية': '',
  'biz:المميزة': '',
  'biz:الفاخرة': ''
};
