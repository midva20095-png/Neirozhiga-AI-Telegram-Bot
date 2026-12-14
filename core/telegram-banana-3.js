'use strict';

const { Markup } = require('telegraf');
const { build, choose } = require('./banana-picker');

function render(model, job) {
    const { text, rows, token } = build(model, job);
    const buttons = rows.map(row => row.map(({ label, value }) =>
        Markup.button.callback(label, 'nb3:' + token + ':' + value)
    ));
    return { text, keyboard: Markup.inlineKeyboard(buttons) };
}

module.exports = { render, choose };
