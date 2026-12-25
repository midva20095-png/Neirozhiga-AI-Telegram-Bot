// Адрес экрана и подписи навигации. Без Telegraf, чтобы тесты не поднимали бота.

function crumb(...parts) {
    return parts.filter(Boolean).join(' › ');
}

function hereLine(path) {
    return `Вы в разделе: ${path}. Выйти: «Отмена».`;
}

function menuText(balance, modelName) {
    return `${crumb('🏠 Меню')}\n\nБаланс: ${balance} кр.\nМодель: ${modelName}`;
}

const NAV_MENU = 'nav_menu';

const RESERVED = [
    /^models_/,
    /^noop_/,
    /^set_model_/,
    /^buy_pkg_/,
    /^transfer_/,
    /^pull_/,
    /^vk_move_/,
    /^optq_/,
    /^optd_/,
    /^brat_ratio_/,
    /^sub_check$/,
    /^text_reset$/,
    /^cancel_support$/,
    /^action_choose_ai$/,
    /^action_buy_credits$/
];

function navCollides(id) {
    return RESERVED.some((re) => re.test(id));
}

module.exports = { crumb, hereLine, menuText, NAV_MENU, navCollides };
