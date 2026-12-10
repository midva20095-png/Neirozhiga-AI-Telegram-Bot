'use strict';
require('../core/test-secrets');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const admin = require('./admin-core');

test('вкладки админки стоят согласованными группами', () => {
    const system = ['genfail', 'journal', 'database', 'links', 'backup', 'settings'];
    assert.deepEqual(admin.groupsFor('tg', ''), [
        ['Обзор и аналитика', ['stats', 'desk', 'auditdesk', 'business']],
        ['Клиенты', ['users', 'ban']],
        ['Финансы', ['financeDesk', 'packages']],
        ['Нейросети', ['models', 'tpl']],
        ['Коммуникации', ['tickets', 'broadcast']],
        ['Система', system]
    ]);
    assert.deepEqual(admin.groupsFor('vk', 'shared'), [
        ['Обзор и аналитика', ['stats', 'desk', 'auditdesk', 'business']],
        ['Клиенты', ['users', 'ban']],
        ['Финансы', ['financeDesk', 'packages']],
        ['Нейросети', ['models', 'tpl']],
        ['Коммуникации', ['tickets', 'broadcast']],
        ['Сообщество', ['assist']],
        ['Система', system]
    ]);
    const community = admin.groupsFor('vk', '214554778');
    assert.deepEqual(community, admin.groupsFor('vk', '230706467'));
    assert.deepEqual(community, [
        ['Обзор и аналитика', ['home', 'stats', 'desk', 'auditdesk', 'business']],
        ['Клиенты', ['users', 'ban']],
        ['Финансы', ['financeDesk', 'packages']],
        ['Нейросети', ['models', 'tpl']],
        ['Коммуникации', ['tickets', 'broadcast']],
        ['Сообщество', ['rate', 'shop', 'donut', 'assist']],
        ['Система', system]
    ]);
    assert.deepEqual(admin.groupsFor('vk', '233239057'), [
        ['Обзор и аналитика', ['home', 'stats', 'desk', 'auditdesk', 'business']],
        ['Клиенты', ['users', 'ban']],
        ['Финансы', ['financeDesk', 'packages']],
        ['Нейросети', ['models', 'tpl']],
        ['Коммуникации', ['tickets', 'broadcast']],
        ['Сообщество', ['rate', 'shop']],
        ['Система', system]
    ]);
    assert.equal(admin.tabsFor('vk', '233239057').includes('donut'), false);
    assert.equal(admin.tabsFor('vk', '233239057').includes('shop'), true);
    assert.equal(admin.tabsFor('vk', '233239057').includes('assist'), false);
    assert.equal(admin.tabsFor('vk', '233239057').includes('rate'), true);
    assert.equal(admin.tabsFor('vk', '233239057').includes('broadcast'), true);
    assert.equal(admin.tabsFor('vk', '233239057').includes('models'), true);
    assert.equal(admin.tabFromHash('#donut', 'vk', '233239057'), 'home');
    assert.equal(admin.tabFromHash('#users', 'vk', '233239057'), 'users');
    assert.deepEqual(admin.tabsFor('tg', ''), ['stats', 'desk', 'auditdesk', 'business', 'users', 'ban', 'financeDesk', 'packages', 'models', 'tpl', 'tickets', 'broadcast', 'genfail', 'journal', 'database', 'links', 'backup', 'settings']);
    assert.equal(admin.tabLabel('database'), 'База данных');
    assert.equal(admin.tabLabel('genfail'), 'Сбои генерации');
    assert.equal(admin.tabsFor('vk', '214554778').includes('genfail'), true);
    assert.equal(admin.tabFromHash('#models', 'tg', ''), 'models');
    assert.equal(admin.tabFromHash('#assist', 'tg', ''), 'stats');
    assert.equal(admin.tabFromHash('#assist', 'vk', 'shared'), 'assist');
    assert.equal(admin.tabFromHash('#donut', 'vk', '214554778'), 'donut');
    assert.equal(admin.tabLabel('broadcast'), 'Рассылка');
});

test('донат оставляет свои карточки, общие остаются на обзоре', () => {
    const html = fs.readFileSync(path.join(__dirname, 'admin.html'), 'utf8');
    const donut = html.slice(html.indexOf('async function loadDonut'), html.indexOf('async function loadRate'));
    const home = html.slice(html.indexOf('async function loadHome'), html.indexOf('async function loadDonut'));
    ['Участники', 'Не доны', 'Людей в рейтинге'].forEach(label => {
        assert.equal(donut.includes('>' + label + '<'), false);
        assert.equal(home.includes('>' + label + '<'), true);
    });
    assert.equal(donut.includes('class="l">Доны сейчас'), false);
    assert.equal(donut.includes('Баллы ·'), false);
    ['Новые подписки', 'Продления', 'Отписки', 'Доны сейчас', 'Отписались', 'Журнал подписок'].forEach(label => {
        assert.equal(donut.includes(label), true);
    });
    assert.equal(html.includes('<span class="tabhead">'), true);
    assert.equal(html.includes('pointer-events:none'), true);
    const stats = html.slice(html.indexOf('async function loadStats'), html.indexOf('async function loadBan'));
    assert.equal(home.includes('paintGenFailures'), false);
    assert.equal(stats.includes('paintGenFailures'), false);
    assert.equal(html.includes("else if (k==='genfail')"), true);
    assert.equal(html.includes('Старые списания'), false);
    assert.equal(html.includes('id="projectSwitch"'), true);
    assert.equal(html.includes('data-act="broadcast-resume"'), false);
    assert.equal(html.includes('Продолжение отключено, чтобы не отправить сообщения повторно'), true);
    assert.equal(html.includes('background:#f4f1ea'), true);
    const bananaHome = home.slice(home.indexOf("home.id === '233239057'"), home.indexOf('Смотрю сообщество'));
    ['Участники', 'Доны', 'аудит', 'клуб'].forEach(label => {
        assert.equal(bananaHome.includes(label), false, label);
    });
});
