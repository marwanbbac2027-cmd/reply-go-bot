// [ar, fr] pairs. Arabic is the default.
const D = {
  app: ['Reply Go', 'Reply Go'],
  'nav.dashboard': ['الرئيسية', 'Tableau de bord'],
  'nav.flows': ['التدفقات', 'Flux'],
  'nav.runs': ['سجل التنفيذ', 'Exécutions'],
  'nav.facebook': ['ربط Facebook', 'Facebook'],
  'nav.settings': ['الإعدادات', 'Paramètres'],
  login: ['تسجيل الدخول', 'Connexion'], username: ['اسم المستخدم', "Nom d'utilisateur"], password: ['كلمة المرور', 'Mot de passe'],
  logout: ['خروج', 'Déconnexion'],
  setup_required: ['لم يتم إعداد كلمة مرور المسؤول بعد. عيّن ADMIN_PASSWORD في متغيرات البيئة ثم أعد التشغيل.', "Le mot de passe admin n'est pas configuré. Définissez ADMIN_PASSWORD puis redémarrez."],
  save: ['حفظ', 'Enregistrer'], cancel: ['إلغاء', 'Annuler'], delete: ['حذف', 'Supprimer'], edit: ['تعديل', 'Modifier'],
  duplicate: ['نسخ', 'Dupliquer'], back: ['رجوع', 'Retour'], close: ['إغلاق', 'Fermer'], refresh: ['تحديث', 'Actualiser'],
  saved: ['تم الحفظ', 'Enregistré'], confirm_delete: ['هل تريد الحذف نهائيًا؟', 'Supprimer définitivement ?'],
  loading: ['جارٍ التحميل…', 'Chargement…'], none: ['لا يوجد شيء بعد', 'Rien pour le moment'],
  // dashboard
  'dash.title': ['لوحة التحكم', 'Tableau de bord'],
  'dash.bot': ['حالة البوت', 'État du bot'], 'dash.bot_on': ['يعمل', 'Actif'], 'dash.bot_off': ['متوقف (الرد التلقائي مغلق)', 'Arrêté (réponse auto désactivée)'],
  'dash.inbound': ['رسائل واردة (24 س)', 'Messages reçus (24 h)'], 'dash.runs': ['تنفيذات (24 س)', 'Exécutions (24 h)'],
  'dash.failed': ['فاشلة', 'Échecs'], 'dash.waiting': ['في الانتظار', 'En attente'], 'dash.errors': ['أخطاء (24 س)', 'Erreurs (24 h)'],
  'dash.flows': ['التدفقات', 'Flux'], 'dash.last': ['آخر نشاط', 'Dernière activité'], 'dash.pages': ['صفحات مرتبطة', 'Pages liées'],
  'dash.new': ['تدفق جديد', 'Nouveau flux'], 'dash.recent': ['آخر التنفيذات', 'Dernières exécutions'],
  // flows
  'flows.title': ['التدفقات', 'Flux'], 'flows.name': ['اسم التدفق', 'Nom du flux'], 'flows.updated': ['آخر تعديل', 'Modifié'],
  'flows.nodes': ['عقد', 'nœuds'], 'flows.default': ['افتراضي', 'Par défaut'], 'flows.make_default': ['اجعله افتراضيًا', 'Définir par défaut'],
  'flows.unset_default': ['إلغاء الافتراضي', 'Retirer par défaut'],
  'flows.activate': ['تفعيل', 'Activer'], 'flows.pause': ['إيقاف', 'Mettre en pause'], 'flows.priority_hint': ['الأعلى في القائمة له الأولوية عند تطابق عدة تدفقات.', "Le plus haut de la liste est prioritaire si plusieurs flux correspondent."],
  'flows.page': ['الصفحة', 'Page'], 'flows.all_pages': ['كل الصفحات', 'Toutes les pages'],
  'status.draft': ['مسودة', 'Brouillon'], 'status.active': ['نشط', 'Actif'], 'status.paused': ['متوقف', 'En pause'],
  'status.running': ['قيد التنفيذ', 'En cours'], 'status.waiting': ['ينتظر', 'En attente'], 'status.completed': ['اكتمل', 'Terminé'], 'status.failed': ['فشل', 'Échec'],
  'overlap': ['تنبيه: يتداخل مع تدفق نشط آخر ("{name}") وسيُنفَّذ الأعلى أولوية فقط.', 'Attention : chevauche un autre flux actif (« {name} ») ; seul le plus prioritaire s’exécute.'],
  // runs
  'runs.title': ['سجل التنفيذ', 'Journal des exécutions'], 'runs.errors': ['سجل الأخطاء', "Journal d'erreurs"], 'runs.steps': ['الخطوات', 'Étapes'],
  'runs.privacy': ['لا يُحفظ نص الرسائل ولا هوية المستخدمين في هذا السجل.', "Ni le texte des messages ni l'identité des utilisateurs ne sont conservés ici."],
  // facebook
  'fb.title': ['ربط Facebook', 'Connexion Facebook'], 'fb.connect': ['تسجيل الدخول عبر Facebook', 'Se connecter avec Facebook'],
  'fb.not_configured': ['غير مُعدّ: عيّن FB_APP_ID و FB_REDIRECT_URI في متغيرات البيئة.', 'Non configuré : définissez FB_APP_ID et FB_REDIRECT_URI.'],
  'fb.pick': ['اختر صفحة لربطها', 'Choisissez une page à lier'], 'fb.connected': ['مرتبطة', 'Connectée'], 'fb.disconnected': ['مفصولة', 'Déconnectée'],
  'fb.disconnect': ['فصل', 'Déconnecter'], 'fb.pages': ['الصفحات', 'Pages'], 'fb.last_event': ['آخر رسالة', 'Dernier message'],
  'fb.env_token': ['رمز البيئة (PAGE_ACCESS_TOKEN) مُعدّ', 'Jeton d’environnement (PAGE_ACCESS_TOKEN) configuré'],
  'fb.oauth_ok': ['تم استلام الصفحات. اختر واحدة.', 'Pages reçues. Choisissez-en une.'],
  'fb.note': ['الرموز تُحفظ مشفّرة في الخادم ولا تصل إلى المتصفح. الربط الحقيقي يتطلب تطبيق Meta بالصلاحيات المناسبة.', "Les jetons sont chiffrés côté serveur et jamais envoyés au navigateur. La liaison réelle exige une app Meta avec les permissions adéquates."],
  'fb.testsend': ['اختبار إرسال حقيقي', "Test d'envoi réel"], 'fb.testsend_warn': ['سيُرسل رسالة حقيقية إلى هذا المعرّف (PSID).', 'Envoie un vrai message à ce PSID.'],
  'fb.send': ['إرسال', 'Envoyer'], 'fb.sent': ['أُرسلت الرسالة', 'Message envoyé'], psid: ['PSID', 'PSID'], message: ['الرسالة', 'Message'],
  // settings
  'set.title': ['الإعدادات', 'Paramètres'], 'set.bot': ['إعدادات البوت', 'Paramètres du bot'], 'set.auto': ['الرد التلقائي (مفتاح عام)', 'Réponse automatique (interrupteur général)'],
  'set.auto_hint': ['عند الإيقاف لا يرسل البوت أي رد.', "Désactivé, le bot n'envoie rien."],
  'set.fallback': ['رد ثابت عند عدم تطابق أي تدفق', "Réponse fixe si aucun flux ne correspond"], 'set.fallback_text': ['نص الرد الثابت (فارغ = النص الافتراضي)', 'Texte (vide = texte par défaut)'],
  'set.account': ['الحساب', 'Compte'], 'set.current_pw': ['كلمة المرور الحالية', 'Mot de passe actuel'], 'set.new_pw': ['كلمة المرور الجديدة (10 أحرف على الأقل)', 'Nouveau mot de passe (10 caractères min.)'],
  'set.change_pw': ['تغيير كلمة المرور', 'Changer le mot de passe'], 'set.language': ['اللغة', 'Langue'], 'set.pw_changed': ['تم تغيير كلمة المرور', 'Mot de passe modifié'],
  // editor
  'ed.palette': ['العقد', 'Nœuds'], 'ed.inspector': ['إعدادات العقدة', 'Paramètres du nœud'], 'ed.select_hint': ['اختر عقدة لتعديلها', 'Sélectionnez un nœud'],
  'ed.unsaved': ['تغييرات غير محفوظة', 'Modifications non enregistrées'], 'ed.validation': ['التحقق', 'Validation'], 'ed.valid': ['التدفق سليم', 'Flux valide'],
  'ed.test': ['وضع الاختبار', 'Mode test'], 'ed.run_test': ['تشغيل المحاكاة', 'Lancer la simulation'], 'ed.test_text': ['رسالة تجريبية', 'Message de test'],
  'ed.test_note': ['محاكاة فقط: لا تُرسل أي رسالة إلى Facebook.', "Simulation uniquement : rien n'est envoyé à Facebook."],
  'ed.replies': ['الردود الناتجة', 'Réponses produites'], 'ed.trigger_no': ['لن يبدأ التدفق: الرسالة لا تطابق شرط البداية.', "Le flux ne démarre pas : le message ne correspond pas au déclencheur."],
  'ed.fit': ['ملاءمة العرض', 'Ajuster'], 'ed.conflict': ['تم تعديل التدفق من مكان آخر. أعد التحميل.', 'Flux modifié ailleurs. Rechargez.'],
  'ed.arm': ['اضغط على العقدة الهدف لإكمال الوصلة', 'Touchez le nœud cible pour relier'], 'ed.paused_invalid': ['حُفظ التدفق لكنه صار غير صالح فأُوقف تلقائيًا.', 'Flux enregistré mais invalide : mis en pause.'],
  'ed.edge': ['وصلة محددة', 'Lien sélectionné'], 'ed.add': ['إضافة', 'Ajouter'], 'ed.label': ['اسم العقدة (اختياري)', 'Nom du nœud (optionnel)'],
  'ed.leave': ['لديك تغييرات غير محفوظة. المغادرة؟', 'Modifications non enregistrées. Quitter ?'],
  // node types
  'nt.start': ['البداية / المُشغِّل', 'Début / Déclencheur'], 'nt.text': ['رسالة نصية', 'Message texte'], 'nt.condition': ['شرط', 'Condition'],
  'nt.delay': ['تأخير', 'Délai'], 'nt.random': ['عشوائي', 'Aléatoire'], 'nt.action': ['إجراء', 'Action'], 'nt.end': ['نهاية', 'Fin'],
  'h.out': ['', ''], 'h.true': ['صحيح', 'Vrai'], 'h.false': ['خطأ', 'Faux'],
  'f.event': ['الحدث', 'Événement'], 'f.event_message': ['وصول رسالة Messenger', 'Message Messenger reçu'],
  'f.filter': ['شرط البدء', 'Filtre de démarrage'], 'f.filter_any': ['أي رسالة', 'Tout message'], 'f.filter_contains_any': ['تحتوي أيًّا من الكلمات', 'Contient un des mots'],
  'f.filter_contains_all': ['تحتوي كل الكلمات', 'Contient tous les mots'], 'f.filter_starts_with': ['تبدأ بـ', 'Commence par'], 'f.filter_equals': ['تساوي', 'Égale'],
  'f.values': ['الكلمات (افصل بفاصلة أو سطر)', 'Mots (séparés par virgule ou ligne)'], 'f.value': ['القيمة', 'Valeur'],
  'f.text': ['نص الرسالة', 'Texte du message'], 'f.combine': ['دمج الشروط', 'Combinaison'], 'f.all': ['كلها (و)', 'Toutes (ET)'], 'f.any': ['أيٌّ منها (أو)', "N'importe laquelle (OU)"],
  'op.contains': ['يحتوي على', 'contient'], 'op.equals': ['يساوي', 'égale'], 'op.starts_with': ['يبدأ بـ', 'commence par'], 'op.ends_with': ['ينتهي بـ', 'finit par'],
  'op.contains_any': ['يحتوي أيًّا من', 'contient un de'], 'op.contains_all': ['يحتوي كل', 'contient tous'],
  'f.add_rule': ['إضافة شرط', 'Ajouter une règle'], 'f.seconds': ['المدة بالثواني (1 – 82800)', 'Durée en secondes (1 – 82800)'],
  'f.branches': ['المسارات والاحتمالات (الوزن)', 'Chemins et poids'], 'f.add_branch': ['إضافة مسار', 'Ajouter un chemin'], 'f.action': ['الإجراء', 'Action'],
  'act.typing_on': ['إظهار "يكتب…"', 'Afficher « écrit… »'], 'act.mark_seen': ['وضع علامة "تمت القراءة"', 'Marquer comme lu'],
  'ed.chars': ['حرف', 'car.'],
  // validation + errors
  'v.no_start': ['لا توجد عقدة بداية', 'Pas de nœud de début'], 'v.multiple_starts': ['بدايات متعارضة: يجب بداية واحدة فقط', 'Plusieurs débuts : un seul autorisé'],
  'v.unknown_type': ['نوع عقدة غير معروف', 'Type de nœud inconnu'], 'v.text_empty': ['الرسالة فارغة', 'Message vide'], 'v.text_too_long': ['الرسالة أطول من 2000 حرف', 'Message > 2000 caractères'],
  'v.condition_no_rules': ['الشرط بلا قواعد', 'Condition sans règle'], 'v.condition_rule_empty': ['قاعدة شرط بلا قيمة', 'Règle sans valeur'],
  'v.delay_out_of_range': ['مدة التأخير خارج النطاق', 'Délai hors limites'], 'v.random_min_branches': ['العشوائي يحتاج مسارين على الأقل', 'Aléatoire : 2 chemins minimum'],
  'v.random_zero_weights': ['كل الأوزان صفر', 'Tous les poids sont nuls'], 'v.start_filter_empty': ['شرط البدء بلا كلمات', 'Filtre de démarrage vide'],
  'v.cycle': ['يوجد تكرار حلقي في التدفق', 'Boucle dans le flux'], 'v.flow_empty': ['البداية غير موصولة بأي عقدة', 'Le début n’est relié à rien'],
  'v.node_unreachable': ['عقدة غير متصلة بالبداية', 'Nœud non relié au début'], 'v.output_unconnected': ['مخرج غير موصول (ينتهي التدفق هنا)', 'Sortie non reliée (le flux s’arrête)'],
  'v.overlaps_with': ['يتداخل مع تدفق آخر', 'Chevauche un autre flux'],
  'e.invalid_credentials': ['بيانات الدخول غير صحيحة', 'Identifiants incorrects'], 'e.rate_limited': ['محاولات كثيرة. حاول لاحقًا.', 'Trop de tentatives. Réessayez plus tard.'],
  'e.unauthorized': ['انتهت الجلسة', 'Session expirée'], 'e.flow_invalid': ['لا يمكن التفعيل: التدفق يحتوي أخطاء', 'Activation impossible : le flux contient des erreurs'],
  'e.version_conflict': ['تم تعديل التدفق من مكان آخر', 'Flux modifié ailleurs'], 'e.weak_password': ['كلمة المرور ضعيفة', 'Mot de passe trop faible'],
  'e.invalid_name': ['اسم غير صالح (1 – 80 حرفًا)', 'Nom invalide (1 – 80 car.)'], 'e.network': ['تعذّر الاتصال بالخادم', 'Serveur injoignable'],
  'e.send_failed': ['فشل الإرسال عبر Meta', 'Échec de l’envoi via Meta'], 'e.facebook_not_configured': ['ربط Facebook غير مُعدّ', 'Facebook non configuré'],
  'e.no_page_token': ['لا يوجد رمز للصفحة', 'Pas de jeton pour la page'], 'e.invalid_psid': ['PSID غير صالح', 'PSID invalide'], 'e.error': ['حدث خطأ', 'Une erreur est survenue'],
  'e.invalid_flow': ['بنية التدفق غير صالحة', 'Structure de flux invalide'],
};

let lang = (() => { try { return localStorage.getItem('rg_lang') === 'fr' ? 'fr' : 'ar'; } catch { return 'ar'; } })();
export const getLang = () => lang;
export function setLang(l) {
  lang = l === 'fr' ? 'fr' : 'ar';
  try { localStorage.setItem('rg_lang', lang); } catch { /* ignore */ }
  apply();
}
export function apply() {
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
}
export function t(key, vars) {
  const e = D[key];
  let s = e ? e[lang === 'fr' ? 1 : 0] : key;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.replace(`{${k}}`, v);
  return s;
}
export const errText = (code) => (D[`e.${code}`] ? t(`e.${code}`) : t('e.error'));
export const vText = (code) => (D[`v.${code}`] ? t(`v.${code}`) : code);
