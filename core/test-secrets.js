const PROVIDER_AND_PAYMENT = [
    'BRATUKHA_API_KEY',
    'BRATUKHA_TOKEN',
    'KIE_API_KEY',
    'GIGACHAT_AUTH_KEY',
    'GEMINI_API_KEY',
    'GOOGLE_API_KEY',
    'YOOKASSA_SHOP_ID',
    'YOOKASSA_SECRET_KEY'
];

function stripLiveSecrets() {
    for (const key of PROVIDER_AND_PAYMENT) {
        if (process.env[key]) process.env[key] = '';
    }
}

stripLiveSecrets();

module.exports = { stripLiveSecrets, PROVIDER_AND_PAYMENT };
