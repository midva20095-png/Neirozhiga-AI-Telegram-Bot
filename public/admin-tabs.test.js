'use strict';
require('../core/test-secrets');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const admin = require('./admin-core');

test('вкладки админки стоят согласованными группами', () => {
    assert.deepEqual(admin.groupsFor('tg', ''), [
        ['Обзор', ['stats']],
        ['Клиенты', ['users', 'ban', 'tickets', 'broadcast']],
        ['Каталог', ['tpl', 'models', 'packages']],
        ['Система', ['journal', 'settings', 'genfail']]
    ]);
    assert.deepEqual(admin.groupsFor('vk', 'shared'), [
        ['Обзор', ['stats']],
        ['Клиенты', ['users', 'ban', 'tickets', 'broadcast']],
        ['Каталог', ['tpl', 'models', 'packages']],
        ['Кафедра', ['assist']],
        ['Система', ['journal', 'settings', 'genfail']]
    ]);
    const community = admin.groupsFor('vk', '214554778');
    assert.deepEqual(community, admin.groupsFor('vk', '230706467'));
    assert.deepEqual(community, [
        ['Обзор', ['home']],
        ['Сообщество', ['rate', 'shop', 'donut', 'assist']],
        ['Клиенты', ['users', 'ban', 'tickets']]
    ]);
    assert.deepEqual(admin.groupsFor('vk', '233239057'), [
        ['Обзор', ['home']],
        ['Клиенты', ['users', 'ban', 'tickets']]
    ]);
    assert.equal(admin.tabsFor('vk', '233239057').includes('donut'), false);
    assert.equal(admin.tabsFor('vk', '233239057').includes('shop'), false);
    assert.equal(admin.tabsFor('vk', '233239057').includes('assist'), false);
    assert.equal(admin.tabsFor('vk', '233239057').includes('rate'), false);
    assert.equal(admin.tabsFor('vk', '233239057').includes('broadcast'), false);
    assert.equal(admin.tabFromHash('#donut', 'vk', '233239057'), 'home');
    assert.equal(admin.tabFromHash('#users', 'vk', '233239057'), 'users');
    assert.deepEqual(admin.tabsFor('tg', ''), ['stats', 'users', 'ban', 'tickets', 'broadcast', 'tpl', 'models', 'packages', 'journal', 'settings', 'genfail']);
    assert.equal(admin.tabLabel('genfail'), 'Сбои генерации');
    assert.equal(admin.tabsFor('vk', '214554778').includes('genfail'), false);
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
    ['Участники', 'Доны', 'рейтинг', 'аудит', 'клуб'].forEach(label => {
        assert.equal(bananaHome.includes(label), false, label);
    });
});
