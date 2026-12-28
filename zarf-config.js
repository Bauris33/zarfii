// رابط خادم ظرف على Cloudflare
window.ZARF_API = 'https://zarf.varux.workers.dev/';

// التجربة المجانية على واتساب: اجعلها true بعد اعتماد قالب zarf_trial وإضافة WA_TOKEN وWA_PHONE_ID في Cloudflare.
window.ZARF_TRIAL = false;

// روابط الدفع من Stripe لكل باقة. ضع الرابط بين علامتي التنصيص.
// إن بقي الرابط فارغاً، يُحفظ الطلب ويظهر للزبون أننا سنراسله على واتساب.
window.ZARF_PAY = {
  'occ:الأساسية': 'https://buy.stripe.com/5kQ00j9gQ4Rh5J3d7R4Ni0d',
  'occ:المميزة': 'https://buy.stripe.com/9B6aEXgJigzZgnH1p94Ni0e',
  'occ:الفاخرة': 'https://buy.stripe.com/cNi8wPgJi0B1b3n4Bl4Ni0f',
  'biz:الأساسية': '',
  'biz:المميزة': '',
  'biz:الفاخرة': '',
  // تذاكر الباركود (صفحة tickets.html)
  'tk:self': '',
  'tk:self_hall': '',
  'tk:managed': '',
  'tk:managed_hall': ''
};
