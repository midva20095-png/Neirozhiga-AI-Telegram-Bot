require('dotenv').config();
const { startBot } = require('./core/bot');
const { startWebApp } = require('./ui_modules/webapp_server');

console.log('🚀 Запуск системы...');

let app = null;

try {
    app = startWebApp(); // 👈 Сохраняем запущенный сервер
} catch (e) {
    console.error('⚠️ Ошибка запуска WebApp:', e.message);
}

// Do not start either polling loop against a partially initialized database.
const { errorCode } = require('./core/database-start');
function startCommunities() {
    Promise.resolve().then(() => require('./core/vk').startVk()).catch(error => {
        console.error('⚠️ ВК не запущен:', errorCode(error));
    });
}

startBot(app, startCommunities).catch(error => {
    console.error('❌ Ошибка запуска ядра бота:', errorCode(error));
    process.exit(1);
});
