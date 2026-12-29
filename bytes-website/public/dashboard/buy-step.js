// What a buyer is asked and shown before Stripe's payment page: two questions, then the key information that fits their
// answers. The page (billing-page.js) shows it, and crm-api checks the same answers against the same lists.
//
// INFO_VERSION names the words. It is kept with every sale, so that what a buyer saw can be shown later. Change any words
// or a price, and it needs a new version, with its exact text in crm-api-worker/test/key-info/<version>.json. A file of
// a version that has been live is never changed.
export const INFO_VERSION = '2026-12-29';

export const BUYERS = ['business', 'private'];
// ISO 3166-1, and Kosovo, which has no code of its own there but does at Stripe
export const COUNTRIES = ('AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ '
    + 'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR '
    + 'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP '
    + 'KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ '
    + 'NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW '
    + 'SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ '
    + 'UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW').split(' ');
// Nobody there can buy a plan
const NOT_SOLD = 'BY CU IR KP RU SY'.split(' ');
// No private buyers there. The second line of the EU's: its regions that have a code of their own
const EU = ('AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IT LT LU LV MT NL PL PT RO SE SI SK '
    + 'AX GF GP MF MQ RE YT').split(' ');
const LIKE_EU = 'IS LI NO SJ'.split(' '); // SJ: Svalbard, which is in Norway

export const PAY_NOTE = 'You pay by card, in US dollars, on Stripe\'s page. Private individuals who live in the EU, Norway, Iceland or Liechtenstein can\'t buy a plan yet.';

export const answered = (buyer, country) => BUYERS.includes(buyer) && COUNTRIES.includes(country);

// Why this buyer can't buy, or ''
export function refusal(buyer, country) {
    if (NOT_SOLD.includes(country)) return 'We can\'t sell plans in this country.';
    const where = buyer !== 'private' ? '' : EU.includes(country) ? 'the EU' : LIKE_EU.includes(country) ? countryName(country) : '';
    return where && `We don't sell paid plans to private individuals who live in ${where} yet. Your Free plan goes on as it is.`;
}

const priceOf = (plan, data) => `${data.currency}${plan.price.toLocaleString('en-GB')}`;

// The key information, all of it in one place. plan and data: from plans.json
export function keyInfo(plan, buyer, data) {
    const price = priceOf(plan, data);
    return {
        title: `${plan.name} plan: key information`,
        lines: [
            'Your plan renews every month, and you keep paying, until you cancel. There is no minimum term.',
            `You pay ${price} today, then ${price} every month, in US dollars. We don't add VAT.`,
            `The least you will pay in total is ${price}.`,
            'Your price stays the same unless you accept a new one.',
            'To stop, open “Plan & billing” in your dashboard and choose “Cancel my plan”, or email contact@bytesfx.com. Cancel before your renewal date to avoid the next payment. You don\'t need to give any other notice.',
            buyer === 'private' ? 'You can change your mind within 14 days of buying and get a full refund. To do so, email contact@bytesfx.com.'
                : 'If this is your business\'s first BytesFX plan, you can change your mind within 14 days of buying and get a full refund. If you are in fact buying for private reasons, you can do this for every purchase. To do so, email contact@bytesfx.com.',
        ],
    };
}

// Beside the checkbox on Stripe's page, in place of Stripe's own words there. The link is written the way Stripe takes it
export const agreeText = (plan, data, terms) => `I agree to the [Terms of Service](${terms}), and I understand that I pay ${priceOf(plan, data)} today, then ${priceOf(plan, data)} every month until I cancel.`;

let names;
export function countryName(code) {
    try { return (names ||= new Intl.DisplayNames(['en-GB'], { type: 'region' })).of(code) || String(code); } catch { return String(code ?? ''); }
}

// For BytesFX, from what is kept with the subscription. '' for one sold before the questions, or changed by hand in Stripe
export const boughtFor = (kept) => (!answered(kept?.buyer, kept?.country) ? ''
    : `${kept.buyer === 'business' ? 'Bought for a business' : 'Bought by a private individual'}. Country: ${countryName(kept.country)}.`);
