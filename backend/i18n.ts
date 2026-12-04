import fs from 'node:fs';
import path from 'node:path';
import type { LocaleCode } from './types.js';

const EXTRA_TRANSLATIONS: Record<LocaleCode, Record<string, string>> = {
  en: {
    'Login with Password': 'Login with Password',
    'Login with OTP': 'Login with OTP',
    'Security Captcha': 'Security Captcha',
    'Enter captcha answer': 'Enter captcha answer',
    'Refresh captcha': 'Refresh captcha',
    'Invalid captcha answer. Please try again.': 'Invalid captcha answer. Please try again.',
    'OTP Login': 'OTP Login',
    'Set Password (Optional)': 'Set Password (Optional)',
    'Verify & Login': 'Verify & Login',
    'You can also set a new password now for faster login next time.': 'You can also set a new password now for faster login next time.',
    'Group Chat': 'Group Chat',
    'New Group': 'New Group',
    'Group Name': 'Group Name',
    'Select Members': 'Select Members',
    'Create Group': 'Create Group',
    'Typing...': 'typing...',
    'Send Gift': 'Send Gift',
    'Your Star Balance': 'Your Star Balance',
    'Stars': 'Stars',
    'Stars History': 'Stars History',
    'FAQs': 'FAQs',
    'Frequently Asked Questions': 'Frequently Asked Questions',
    'Snow Effect': 'Seasonal Snow Effect',
    'Auto (Nov 20 - Mar 10)': 'Auto (Nov 20 – Mar 10)',
    'Always On': 'Always On',
    'Disabled': 'Disabled',
    'Snow Intensity': 'Snow Intensity',
    'Gentle': 'Gentle',
    'Medium': 'Medium',
    'Festive': 'Festive',
    'Author & Branding': 'Author & Branding',
    'Author Name': 'Author Name',
    'Author GitHub URL': 'Author GitHub URL',
    'Built by': 'Built by',
    'Caption (Optional)': 'Caption (Optional)',
    'GIF': 'GIF',
    'Select Image, GIF or Video': 'Select Image, GIF or Video',
    'Max size: 20MB. (JPG, PNG, WEBP, GIF, MP4, WEBM)': 'Max size: 20MB. (JPG, PNG, WEBP, GIF, MP4, WEBM)',
    'Hide Stories from Non-Contacts': 'Hide Stories from Non-Contacts',
    'Only your contacts can view your stories.': 'Only your contacts can view your stories.',
    'Viewed by': 'Viewed by',
    'Views': 'Views',
    'Reply to story...': 'Reply to story...',
    'Send': 'Send',
    'Block User': 'Block User',
    'Unblock User': 'Unblock User',
    'Anonymous': 'Anonymous',
    'Remove Logo': 'Remove Logo',
    'Remove Favicon': 'Remove Favicon',
    'Toggle Snow': 'Toggle Snow',
    'Install App': 'Install App',
    'Install Application': 'Install Application',
    'Install as a fast mobile & tablet app with offline support.': 'Install as a fast mobile & tablet app with offline support.',
    'Add to your home screen for full-screen chat & instant access.': 'Add to your home screen for full-screen chat & instant access.',
    'Tap Share -> Add to Home Screen': 'How to Install on iOS',
    'Later': 'Later',
    'I Already Installed It': 'I Already Installed It',
    'Offline Mode — Cached view': 'Offline Mode — Cached view',
  },
  ru: {
    'Login with Password': 'Вход по паролю',
    'Login with OTP': 'Вход по OTP-коду',
    'Security Captcha': 'Защитная капча',
    'Enter captcha answer': 'Введите ответ',
    'Refresh captcha': 'Обновить капчу',
    'Invalid captcha answer. Please try again.': 'Неверный ответ капчи. Попробуйте ещё раз.',
    'OTP Login': 'Вход по OTP',
    'Set Password (Optional)': 'Установить пароль (необязательно)',
    'Verify & Login': 'Подтвердить и войти',
    'You can also set a new password now for faster login next time.': 'Вы также можете задать пароль для быстрого входа в следующий раз.',
    'Group Chat': 'Групповой чат',
    'New Group': 'Новая группа',
    'Group Name': 'Название группы',
    'Select Members': 'Выберите участников',
    'Create Group': 'Создать группу',
    'Typing...': 'печатает...',
    'Send Gift': 'Отправить подарок',
    'Your Star Balance': 'Ваш баланс звёзд',
    'Stars': 'Звёзды',
    'Stars History': 'История звёзд',
    'FAQs': 'Частые вопросы',
    'Frequently Asked Questions': 'Часто задаваемые вопросы',
    'Snow Effect': 'Сезонный эффект снега',
    'Auto (Nov 20 - Mar 10)': 'Авто (20 ноя – 10 мар)',
    'Always On': 'Всегда включён',
    'Disabled': 'Отключён',
    'Snow Intensity': 'Интенсивность снега',
    'Gentle': 'Лёгкий',
    'Medium': 'Средний',
    'Festive': 'Праздничный',
    'Author & Branding': 'Автор и брендинг',
    'Author Name': 'Имя автора',
    'Author GitHub URL': 'Ссылка на GitHub автора',
    'Built by': 'Автор',
    'Caption (Optional)': 'Подпись (необязательно)',
    'GIF': 'GIF',
    'Select Image, GIF or Video': 'Выберите фото, GIF или видео',
    'Max size: 20MB. (JPG, PNG, WEBP, GIF, MP4, WEBM)': 'Макс. размер: 20 МБ. (JPG, PNG, WEBP, GIF, MP4, WEBM)',
    'Hide Stories from Non-Contacts': 'Скрыть истории от посторонних',
    'Only your contacts can view your stories.': 'Только ваши контакты могут видеть ваши истории.',
    'Viewed by': 'Просмотрели',
    'Views': 'Просмотры',
    'Reply to story...': 'Ответить на историю...',
    'Send': 'Отправить',
    'Block User': 'Заблокировать',
    'Unblock User': 'Разблокировать',
    'Anonymous': 'Аноним',
    'Remove Logo': 'Удалить логотип',
    'Remove Favicon': 'Удалить фавикон',
    'Toggle Snow': 'Снег вкл/выкл',
    'Install App': 'Установить',
    'Install Application': 'Установить приложение',
    'Install as a fast mobile & tablet app with offline support.': 'Установите как быстрое приложение для телефона и планшета.',
    'Add to your home screen for full-screen chat & instant access.': 'Добавьте на экран «Домой» для быстрого полноэкранного входа.',
    'Tap Share -> Add to Home Screen': 'Как установить на iOS',
    'Later': 'Позже',
    'I Already Installed It': 'Уже установлено',
    'Offline Mode — Cached view': 'Нет сети — офлайн-режим',
  },
  tk: {
    'Login with Password': 'Parol bilen giriş',
    'Login with OTP': 'OTP kod bilen giriş',
    'Security Captcha': 'Howpsuzlyk kapçasy',
    'Enter captcha answer': 'Jogaby giriziň',
    'Refresh captcha': 'Kapçany täzele',
    'Invalid captcha answer. Please try again.': 'Kapça jogaby nädogry. Täzeden synanyşyň.',
    'OTP Login': 'OTP Giriş',
    'Set Password (Optional)': 'Parol goýmak (Islege görä)',
    'Verify & Login': 'Tassykla we Gir',
    'You can also set a new password now for faster login next time.': 'Indiki gezek çalt girmek üçin şu wagt täze parol hem belläp bilersiňiz.',
    'Group Chat': 'Topar Söhbeti',
    'New Group': 'Täze Topar',
    'Group Name': 'Toparyň ady',
    'Select Members': 'Agzalary saýlaň',
    'Create Group': 'Topar döret',
    'Typing...': 'ýazýar...',
    'Send Gift': 'Sowgat iber',
    'Your Star Balance': 'Ýyldyz balansyňyz',
    'Stars': 'Ýyldyzlar',
    'Stars History': 'Ýyldyz taryhy',
    'FAQs': 'Sorag-Jogap',
    'Frequently Asked Questions': 'Köp soralýan soraglar',
    'Snow Effect': 'Möwsümleýin gar effekti',
    'Auto (Nov 20 - Mar 10)': 'Awto (20 Noý – 10 Mar)',
    'Always On': 'Hemişe açyk',
    'Disabled': 'Öçürilen',
    'Snow Intensity': 'Gar güýji',
    'Gentle': 'Ýuwaş',
    'Medium': 'Ortaça',
    'Festive': 'Baýramçylyk',
    'Author & Branding': 'Awtor we Brend',
    'Author Name': 'Awtoryň ady',
    'Author GitHub URL': 'Awtoryň GitHub salgysy',
    'Built by': 'Awtor',
    'Caption (Optional)': 'Ýazgy (Islege görä)',
    'GIF': 'GIF',
    'Select Image, GIF or Video': 'Surat, GIF ýa-da Wideo saýlaň',
    'Max size: 20MB. (JPG, PNG, WEBP, GIF, MP4, WEBM)': 'Iň uly göwrüm: 20MB. (JPG, PNG, WEBP, GIF, MP4, WEBM)',
    'Hide Stories from Non-Contacts': 'Hekaýalary nätanyşlardan gizle',
    'Only your contacts can view your stories.': 'Diňe habarlaşyklaryňyz hekaýalaryňyzy görüp biler.',
    'Viewed by': 'Görenler',
    'Views': 'Görüşler',
    'Reply to story...': 'Hekaýa jogap ýaz...',
    'Send': 'Iber',
    'Block User': 'Petikle',
    'Unblock User': 'Petiklemegi aýyr',
    'Anonymous': 'Näbelli',
    'Remove Logo': 'Logotypy aýyr',
    'Remove Favicon': 'Fawikony aýyr',
    'Toggle Snow': 'Gar effekti',
    'Install App': 'Programmany gur',
    'Install Application': 'Programmany gurnamak',
    'Install as a fast mobile & tablet app with offline support.': 'Telefon we planşet üçin çalt programma hökmünde gurnaň.',
    'Add to your home screen for full-screen chat & instant access.': 'Doly ekran söhbetdeşlik üçin baş ekrana goşuň.',
    'Tap Share -> Add to Home Screen': 'iOS-da gurnamak',
    'Later': 'Soňra',
    'I Already Installed It': 'Men eýýäm gurnadym',
    'Offline Mode — Cached view': 'Awtonom tertip — internetsiz',
  },
};

const dictionaries: Record<LocaleCode, Record<string, string>> = {
  en: {},
  ru: {},
  tk: {},
};

for (const loc of ['en', 'ru', 'tk'] as LocaleCode[]) {
  try {
    const filePath = path.join(process.cwd(), 'backend', 'lang', `${loc}.json`);
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Record<string, string>;
      dictionaries[loc] = { ...parsed, ...EXTRA_TRANSLATIONS[loc] };
    } else {
      dictionaries[loc] = { ...EXTRA_TRANSLATIONS[loc] };
    }
  } catch {
    dictionaries[loc] = { ...EXTRA_TRANSLATIONS[loc] };
  }
}

export function normalizeLocale(input: unknown): LocaleCode {
  if (input === 'ru' || input === 'tk' || input === 'en') return input;
  return 'en';
}

export function createTranslator(locale: LocaleCode) {
  const dict = dictionaries[locale] || dictionaries.en;
  const fallback = dictionaries.en;
  return function __(key: string, params?: Record<string, string | number>): string {
    let text = dict[key] ?? fallback[key] ?? key;
    if (params) {
      for (const [pKey, pVal] of Object.entries(params)) {
        text = text.replaceAll(`:${pKey}`, String(pVal));
      }
    }
    return text;
  };
}
