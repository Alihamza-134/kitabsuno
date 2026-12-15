import type { LanguageCode, OcrLanguageOverride } from "../types/book";
import {
  normalizeArabicPresentationForms,
  normalizeArabicUrduVariants,
  stripDiacriticsFromText,
} from "./textProcessor";

export type DetectedImageScript = "arabic_script" | "latin" | "mixed" | "unknown";

export interface OcrQualityBreakdown {
  passed: boolean;
  qualityScore: number; // 0..100
  meanConfidence: number; // 0..1
  dictionaryMatchRatio: number; // 0..1
  scriptConsistency: number; // 0..1
  charPlausibility: number; // 0..1
  arabicScriptShare: number; // 0..1
  latinScriptShare: number; // 0..1
  tokenCount: number;
  matchedTokenCount: number;
  failureReasons: string[];
}

const URL_OR_WATERMARK_LINE_RE =
  /(?:https?:\/\/|www\.|bit\.ly\/|t\.me\/|wa\.me\/|\b[a-z0-9][a-z0-9-]{1,32}\.(?:com|org|net|pk|in|edu|gov|info|io|co\.uk|org\.pk|pk)\b|kitabosunnat|mohaddis|muhaddis|marfat|archive\.org|rekhta\.org|downloaded\s+from|free\s+download\s+from)/i;

const URDU_WATERMARK_PHRASE_RE =
  /(?:کتاب\s*و\s*سنت|محدث\s*لائبریری|ڈاؤن\s*لوڈ\s*کیجیے|آن\s*لائن\s*مطالعہ|بغیر\s*اجازت\s*شائع|تجارتی\s*یا\s*دوسرے\s*مادی\s*مقاصد)/i;

/**
 * Splits OCR lines and optionally strips watermark / URL header/footer lines
 * from the reading body while preserving them in `skippedLines` for diagnostics.
 */
export function partitionWatermarkAndUrlLines(
  rawText: string,
  skipWatermarksAndUrls: boolean
): { cleanText: string; skippedLines: string[] } {
  const normalized = normalizeArabicPresentationForms(rawText || "").replace(
    /\r\n/g,
    "\n"
  );
  if (!skipWatermarksAndUrls) {
    return { cleanText: normalized.trim(), skippedLines: [] };
  }

  const lines = normalized.split("\n");
  const kept: string[] = [];
  const skipped: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      kept.push("");
      continue;
    }

    const strippedUrl = trimmed
      .replace(/(?:https?:\/\/|www\.)\S+/gi, "")
      .replace(
        /\b[a-z0-9][a-z0-9-]{1,32}\.(?:com|org|net|pk|in|edu|gov|info|io|co\.uk|org\.pk)\S*/gi,
        ""
      )
      .trim();

    const isMostlyUrl =
      URL_OR_WATERMARK_LINE_RE.test(trimmed) && strippedUrl.length < 18;
    const isEdgeLine = i <= 1 || i >= lines.length - 2;
    const isPureEdgeWatermark =
      isEdgeLine &&
      (URL_OR_WATERMARK_LINE_RE.test(trimmed) ||
        URDU_WATERMARK_PHRASE_RE.test(trimmed)) &&
      trimmed.length <= 85;

    if (isMostlyUrl || isPureEdgeWatermark) {
      skipped.push(trimmed);
      continue;
    }

    // Inline URL inside a real sentence: strip only the URL token
    if (URL_OR_WATERMARK_LINE_RE.test(trimmed)) {
      const cleanedLine = trimmed
        .replace(/(?:https?:\/\/|www\.)\S+/gi, "")
        .replace(
          /\b[a-z0-9][a-z0-9-]{1,32}\.(?:com|org|net|pk|in|edu|gov|info|io|co\.uk|org\.pk)\S*/gi,
          ""
        )
        .replace(/\s{2,}/g, " ")
        .trim();
      if (cleanedLine.length >= 4) {
        kept.push(cleanedLine);
      } else {
        skipped.push(trimmed);
      }
      continue;
    }

    kept.push(lines[i]);
  }

  const cleanText = kept
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { cleanText, skippedLines: skipped };
}

/**
 * Normalizes any Urdu/Arabic word token to a script-canonical form (stripped of harakat,
 * unified Alef/Yeh/Kaf/Heh) for fast offline dictionary lookup.
 */
export function normalizeRtlDictToken(word: string): string {
  const base = stripDiacriticsFromText(normalizeArabicPresentationForms(word))
    .replace(/[^\u0600-\u06FF]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ی")
    .replace(/ي/g, "ی")
    .replace(/ے/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/ه/g, "ہ")
    .replace(/[ةۃ]/g, "ہ")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ی");
  return normalizeArabicUrduVariants(base, "ur")
    .replace(/ے/g, "ی")
    .replace(/ہ/g, "ہ");
}

// High-frequency Urdu & Persian-loan literary/book lexicon (normalized via normalizeRtlDictToken)
const RAW_URDU_WORDS = `
کا کی کے کو نے سے میں پر اور یہ وہ اس ان جو جس جن ہم تم آپ تو کون کیا کہاں کب کیوں کیسے کتنا کتنی کتنے
ہے ہیں ہو ہوں تھا تھی تھے ہوگا ہوگی ہوںگے ہوا ہوئی ہوئے ہوتا ہوتی ہوتے رہا رہی رہے چکا چکی چکے دیا دی دیے لیا لی لیے گیا گئی گئے
کر کرنا کرتی کرتے کرتا کیا کیے کرکی کے لیے لئے بغیر ساتھ پاس درمیان پہلے بعد اندر باہر اوپر نیچے سامنے پیچھے قریب دور علاوہ مطابق ذریعے سبب وجہ
نہ نہیں مت بھی ہی تو تک اگر مگر لیکن کیونکہ چنانچہ لہٰذا بلکہ یعنی گویا حالانکہ جب جبکہ جہاں وہاں یہاں اب تب پھر کبھی ہمیشہ اکثر عموماً
سب ہر کچھ کوئی کسی ایک دو تین چار پانچ چھ سات آٹھ نو دس گیارہ بارہ تیرہ چودہ پندرہ سولہ سترہ اٹھارہ انیس بیس پچیس تیس چالیس پچاس سو ہزار لاکھ کروڑ پہلا دوسرا تیسرا چوتھا پانچواں چھٹا آخری مزید دیگر تمام کل
کتاب کتب کتابیں صفحہ صفحات جلد جلدیں باب ابواب فصل مضمون مضامین مقالہ مقالات دیباچہ مقدمہ تعارف خلاصہ فہرست حاشیہ ضمیمہ ایڈیشن اشاعت طبع ناشر مصنف مؤلف مترجم قاری قارئین مطبع
علم علوم عالم علما علماء تحقیق محقق محققین مطالعہ تعلیم تربیت تدریس درس مدرسہ جامعہ کالج یونیورسٹی اسکول لائبریری مکتبہ دارالاشاعت مجلس ادارہ تالیف
اردو عربی فارسی انگریزی زبان لفظ الفاظ معنی معانی عبارت متن تحریر تقریر بیان گفتگو بحث سوال جواب مسئلہ مسائل تفصیل مختصر واضح وضاحت
اللہ خدا رسول نبی پیغمبر قرآن حدیث سنت فقہ شریعت اسلام اسلامی مسلمان ایمان دین دنیا آخرت جنت دوزخ نماز روزہ حج زکوۃ دعا ذکر تسبیح تلاوت
تعالی سبحانہ عز وجل صلی علیہ وسلم رضى رحمہ عزت مآب محترم جناب صاحب ڈاکٹر پروفیسر مولانا علامہ مفتی شیخ حافظ قاری سید میر حضرت امام
سوم اول دوم چہارم پنجم ششم ہفتم ہشتم نہم دہم سنہ سال ماہ مہینہ دن رات صبح شام وقت زمانہ دور صدی تاریخ تاریخی واقعہ واقعات ہجری عیسوی
مکہ مدینہ یثرب ابواء قبا بدر احد خندق حدیبیہ طائف لاہور کراچی اسلام آباد دہلی لکھنؤ قاہرہ بغداد دمشق لندن واشنگٹن پیرس برلن پاکستان بھارت ہندوستان ملک ممالک دنیا عالم عالمی
رابطہ سیکرٹری جنرل صدر وزیر اعظم حکومت ریاست قانون آئین عدل انصاف حق حقوق فرض فرائض اخلاق اخلاقیات معاشرت معاشرہ قوم قومی عوام عوامی
فوج افواج عسکری دفاع دفاعی جنگ معیشت اقتصادی بجٹ سیاست سیاسی تجزیہ رپورٹ خبر اخبار جرائد رسالہ رسائل مضمون نگار فیلو ریسرچ ماہر ماہرین
محنت کوشش کاوش خدمت مدد تعاون شکر شکریہ جزاکم السلام علیکم برکاتہ رحمت مغفرت ہدایت روشنی فکر نظر خیال رائے آرا انداز صورت حال
بڑا بڑی بڑے چھوٹا چھوٹی چھوٹے نیا نئی نئے پرانا پرانی پرانے اچھا اچھی اچھے برا بری برے صحیح غلط سچ جھوٹ سچا آسان مشکل عام خاص اہم بنیادی عظیم بلند
زیادہ کم بہت نہایت انتہائی بے حد بالکل صرف فقط شاید ضرور یقیناً غالباً عموماً خصوصاً خاص طور پر دراصل فی الحقیقت بلکہ
بنام بن بنت ولد ابن ابو ام عبداللہ محمد احمد ابراہیم خالد طارق عائشہ صدیقہ عمر علی عثمان حسن حسین آمنہ عبدالمطلب حلیمہ خدیجہ فاطمہ سفیان حمزہ عباس بلال
انھوں انہوں انھیں انہیں خود اپنا اپنی اپنے آپس ایک دوسرے ہرگز تمام تر بشمول سمیت مثلاً یعنی وغیرہ آن لائن ڈاؤن لوڈ مفت فراہم
اجازت ممانعت خلاف ورزی قانونی شرعی تجارتی مادی مقاصد اشاعت نشر تقسیم رابطہ ای میل پتہ قیمت روپے نمبر ترتیب وار
پنجاب سندھ سرحد بلوچستان کشمیر جنوبی ایشیا برصغیر مشرق وسطی مغرب یورپ امریکہ عرب عجم
پڑھنا سننا بولنا لکھنا دیکھنا جاننا سمجھنا سوچنا ماننا بتانا پوچھنا ملنا آنا جانا رہنا رکھنا لینا دینا پانا کھونا بننا بنانا چلنا چلانا اٹھنا بیٹھنا نکلنا ڈھلنا
شروع آغاز ابتدا انتہا اختتام تکمیل جاری قائم موجود شامل حاصل پیش نشر شائع مرتب تحریر درج محفوظ مشتمل مبنی متفق
ماں والدہ باپ دادا دادی نانا نانی بیٹا بیٹی پوتا پوتی بھائی بہن چچا خالہ خادمہ خاندان گھر اہل لوگ بچہ بچے بچپن یتیم اولاد صلبی کنبہ قبیلہ برادران اخوان اقرباء
آغوش محبت سایہ شفقت دل زخم درد حسرت رحلت وفات قبر زیارت سفر قیام واپسی راستہ راہ منزل مقام میدان صحرا تنہائی
تشریف فرمائے فرمایا کہنے لگے جھٹ پٹ دوڑے پہنچے دیکھا اترا اتار دیا چھوڑ دو بجا شان نرالی ہاتھ پیٹھ نقل حرکت خوش عزت عظمت احترام
کعبہ خانہ کعبہ فرش بچھایا بیٹھتے بیٹھتا قریب ارد گرد سائے سرپرست معیت مسافت کلومیٹر پانچ سو ہزار میل بیماری شدت اختیار
واقعہ خطرہ محسوس حوالے کر عمر برس مہینے دن رات صلبی کسے قسم تقدیر قسمت تنہا یاد وفا شوہر متوفی میاں
ابن ہشام صحیح مسلم بخاری ترمذی نسائی ابو داؤد مسند احمد سیرہ سیرت طبقات ابن سعد تاریخ طبری فتح الباری
شخص محترم خدمت تعارف ترجمہ مسودہ وعدہ تشریف طباعت حسن کمال نظر فضل کرم سرپرستی استاد رہنمائی دوست علمی مشورہ مشوروں نتیجہ کوتاہی ذمہ دار ممنون مصروفیت مصروفیتوں باوجود مختصر جامع تبصرہ صورت نوازا خطاط شکریہ ادا تصحیح کتابت خندہ پیشانی سعادت عزیز آرٹسٹ آخرت آخر دعا امت مسلمہ اصلاح باعث ناشر والدین اساتذہ اکرم شفاعت نصیب مرحلہ تعاون آمین ثم بارک علیہ الرحیق المختوم مبارکپوری سلفیہ موصوف بیت گزری الفاظ لبادہ اوڑھ فوراً حاضر لائے وفا دسمبر ماں بہن بھائی
خاکہ کمپنی اقتدار جمہوریت سیاست سیاسی حکومت پاکستان عدلیہ مشرف یقین شہادت متعین بحران تحریک وکلاء وکلا سوچ مجبور فیصلہ کن نتیجہ تاریخی باب اختیارات مابین کشمکش صورت حال بنیادی استدلال عنصر اقتصادی دونوں طاقت مجموعہ وجود تعلق حد روک تواتر لہٰذا تقویت بخشش انفرادیت نمایاں بااختیار ترغیب عقلی اختیار قوت شامل برتری مستحکم پہلو اصلی انگریزی تحریر مقصد محض نظر مضمون آئندہ خاص طور دور فوجی حاکمیت وضاحت پیپلز پارٹی جماعت جماعتیں ضابطہ اخلاق متفق میثاق دستخط انتخابات مرکز صوبہ پنجاب سندھ بلوچستان سرحد خیبر پختونخوا پختونخواہ مسلم لیگ قاف نون آئینی ترمیم اٹھارہویں قانون قوانین اقدامات شہرت اہم نظام قیام حوالے نتیجہ اخذ پائیدار ملک حالات تبدیلی
انصار مہاجرین منافقین غزوہ غزوات قریش یہود ہجرت نبوت رسالت صحابہ صحابی تشریح تفصیل فہرست مضامین ہاشم ابوطالب خباب ارت احزاب حنین خیبر تبوک صلح قبیلہ قبائل سردار امیر لشکر معرکہ فتح شکست عہد پیمان وفاداری سازش فریب خوف خوفزدہ بزدل حفاظت انتظام مددگار تائید نصرت بشارت تبلیغ دعوت وحی غار حرا جبرائیل امین صادق بنو نضیر قینقاع قریظہ مدینہ منورہ مکہ مکرمہ بیت اللہ مسجد نبوی صفہ اصحاب عرض ناشر طبع جدید ایڈیشن قارئین تبصرہ معیار کاوش تقابل مسودہ کتابت اعراب
اکیاون باون ترپن چون پچپن چھپن ستاون اٹھاون انسٹھ ساٹھ اکسٹھ باسٹھ تریسٹھ
ایڈیشن حقوق اشاعت ترجمہ نقل محفوظ قیمت مجلد سفید آفسیٹ پیپر روڈ ٹیلیفون فیکس لاہور پاکستان ہندوستان فرمانبرداری راہ کرو گے پاؤ گے جملہ مکتبہ سلفیہ مولوی
دارالکتب شیش محل اہتمام مطبع پرنٹرز تقسیم کنندگان واحد شاکر زاہد بشیر صفر مئی مرتب علامہ
مطہرہ تجدد پذیر عطیہ قیامت باقی رہنے والا توشہ عنوانات بعثت مقابلہ تنافس جاری عملی نمونہ واقعاتی پروگرام سانچہ رفتار گفتار کردار اطوار پروردگار تعلق ربط عین مطابق ارشاد
دوستی انسان ذہن روشن غور لفظوں پیچھے چھپا مفہوم جدید ٹیکنالوجی آڈیو مطالعے
قیادت مقام بلند عملی تصویر بھلائی برائی روکتے برپا ایمان نصیف مکرمہ ارشاد
تعلیمات تہذیب ثقافت ادب شاعری نظم نثر غزل قصیدہ مرثیہ داستان افسانہ ناول ڈرامہ تنقید مضامین خطوط سوانح حیات خودنوشت
تجربہ مشاہدہ حقیقت صداقت دیانت امانت شرافت عفت حیا شرم حلم بردباری شجاعت ہمت استقلال استقامت یقین توکل صبر شکر
مسجد منبر محراب اذان اقامت خطبہ امامت مقتدی رکوع سجود تشہد سلام تلاوت قرات حفظ تجوید تفسیر اصول فقہ اجتہاد قیاس اجماع
حلال حرام فرض واجب سنت مستحب مباح مکروہ جائز ناجائز نیکی بدی ثواب گناہ توبہ استغفار مغفرت بخشش عطا کرم عنایت
کائنات آسمان زمین سورج چاند ستارے سمندر دریا پہاڑ جنگل باغات پھول پتے ہوا پانی آگ مٹی موسم بہار خزاں گرمی سردی
صبح سویرے دوپہر سہ پہر شام رات نصف شب سحر افطار وقت لمحہ ساعت گھڑی دن ہفتہ مہینہ سال صدی زمانے حالات واقعات
انسانیت بشریت اخوت مساوات حریت آزادی غلامی ظلم ستم جبر زیادتی انصاف برابری حقوق فرائض ذمہ داری خدمت خلق
معلم استاد شاگرد طالب علم مدرسہ مکتب دارالعلوم خانقاہ درگاہ علمی مرکز کتب خانہ مخطوطہ قلم کاغذ دوات سیاہی حروف الفاظ
`;

// High-frequency Arabic & Quranic/Islamic lexicon
const RAW_ARABIC_WORDS = `
بسم الله الرحمن الرحيم الحمد رب العالمين الملك يوم الدين اياك نعبد نستعين اهدنا الصراط المستقيم
الذي التي الذين اللاتي بنعمته تتم الصالحات اشهد ان لا اله الا وحده شريك له محمدا عبده رسوله
صلى عليه وسلم وصفيه خليله ادى الرسالة بلغ الامانة نصح الامة وكشف الغمة تركها المحجة البيضاء ليلها كنهارها اجمعين رضى عنه عنها عنهم اتباع تبع سنته وعمل بها معهم بعفوك رضاك يا ارحم الراحمين اما بعد فصلى تسليما كثيرا
تبارك تعالى سبحانه عز وجل اللهم امين رحمه غفر وبارك لقد كان لكم اسوة حسنة لمن يرجو ذكر
من في عن على الى حتى مع عند بين قبل بعد فوق تحت دون نحو حول خلال لدى منذ مذ ربما لعل ليت
هذا هذه هؤلاء ذلك تلك اولئك هنا هناك ثم او ام بل لكن لو اذا اذ ان كان يكون كانت كانوا اصبح صار ليس
قال قالوا يقول قلت قلنا حدثنا اخبرنا روى عن ذكر اضاف اشار اكد اوضح بين شرح قرأ كتب جمع
كتاب كتب باب فصل حديث سورة اية القران السنة الشريعة الفقه العقيدة السيرة التاريخ الادب الفكر الثقافة
مقدمة تمهيد خاتمة فهرس الطبعة الثالثة الاولى الثانية الرابعة دار النشر مكتبة جامعة معهد مركز حقوق محفوظة رقم هاتف فاكس
يا ايها الناس امنوا اتقوا اعلموا وجد وجدوا علم علماء فقهاء مسلمون مؤمنون انسان مجتمع امة دولة شعب تفلحوا تملكوا العرب العجم متم ملوكا الجنة
سلام عليكم وبركاته خير شر حق باطل نور ظلمات هدى ضلال صبر شكر توكل اخلاص صدق عدل احسان رحمة حكمة
ليست ليس ما لا لم لن قد سوف سن كل بعض جميع غير سوى مثل نفس عين ذات امر امور شأن سبب نتائج
مكة المدينة رسول نبي صحابة التابعين صحيح مسلم البخاري الترمذي ابو داود النسائي ابن ماجه مسند احمد السيرة النبوية
الدين الدنيا الاخرة الحياة الموت العمل القول القلب العقل الروح النفس العلم المعرفة القراءة الاستماع الفهم النظر البحث الدراسة التجربة
منافقون المنافقون قلوبهم مرض وعد غرور طائفة يثرب مقام ارجعوا بيوتنا عورة فرارا اقطار الفتنة عاهدوا الادبار عهد مسؤولا الموت قليل قليلا اشحة احبط اعمالهم يسيرا احزاب الاحزاب انباء يبدو نصر يفرح ينصر عزيز رحيم
تفسير مبحث مطلب جزء مجلد تحقيق دراسة نشر طبعة التوحيد العقيدة الايمان الاسلام الاحسان
المبعوث رحمة للعالمين الهدى مرشد الانسانية طريق النجاة الفلاح وصحبه خير امة اخرجت للناس تامرون بالمعروف وتنهون المنكر وتؤمنون
سبحان بحمده العظيم استغفر اتوب اليه لا حول ولا قوة بالله العلي قدير حكيم عليم خبير سميع بصير غفور ودود
سورة الفاتحة البقرة عمران النساء المائدة الانعام الاعراف الانفال التوبة يونس هود يوسف الرعد ابراهيم الحجر النحل الاسراء الكهف مريم طه الانبياء الحج المؤمنون النور الفرقان
قراءة تعلم تعليم تربية اخلاق اداب عبادة طاعة دعوة ارشاد موعظة نصيحة فائدة فوائد خلاصة نتيجة اسباب شروط اركان واجبات سنن
`;

const RAW_ENGLISH_WORDS = `
the be to of and a in that have i it for not on with he as you do at this but his by from they we say her she or an will my one all would there their what so up out if about who get which go me when make can like time no just him know take people into year your good some could them see other than then now look only come its over think also back after use two how our work first well way even new want because any these give day most us
is are was were been being has had did does doing made said went came took saw got knew thought found gave told felt became left brought began kept held wrote stood heard let meant set met ran paid sat spoke lay led read grew lost fell sent built understood drew broke spent cut rose drove bought wore chose
book books page pages chapter author edition volume press library print text scan image audio voice read reading listen speaker playback
urdu arabic english language translation script word words sentence paragraph note highlight bookmark search settings font size theme
islamic history defense defence military arms procurement buildup weekly research fellow studies war college king london washington pakistan india
university professor doctor general secretary foundation institute report article newspaper journal review analysis international
free download online copyright permission commercial purpose email address website registration number telephone fax price rights reserved published publication publisher street road city country
should could would may might must shall very much many more such same each every own life world hand time state house place system part number group problem
introduction preface prologue epilogue appendix foreword contents index society culture science religion philosophy literature document edition
device setup permissions voices android browser recommended items attention allow required enable protected offline camera access output completion alert optional built automatically server enter deployed url connect storage prevent deleting saved cache low remind later done continue
human mind thought hidden meaning today digital modern easy clear learn study school teacher student lesson question answer solution chapter section
background ocr pdf apk txt app quality scan scanned sheet retry pause edit language voice reader speech audio download pages ready
information example important general specific public private local global service support feature version update control system check detail details format table chart figure line lines block blocks summary overview
`;

function buildDictSet(raw: string, rtl: boolean): Set<string> {
  const set = new Set<string>();
  for (const tok of raw.split(/\s+/)) {
    const clean = tok.trim();
    if (!clean) continue;
    if (rtl) {
      const norm = normalizeRtlDictToken(clean);
      if (norm.length >= 2) set.add(norm);
    } else {
      const norm = clean.toLowerCase().replace(/[^a-z]/g, "");
      if (norm.length >= 1) set.add(norm);
    }
  }
  return set;
}

export const URDU_DICTIONARY = buildDictSet(RAW_URDU_WORDS, true);
export const ARABIC_DICTIONARY = buildDictSet(RAW_ARABIC_WORDS, true);
export const ENGLISH_DICTIONARY = buildDictSet(RAW_ENGLISH_WORDS, false);

// Common Urdu & Arabic suffixes and prefixes to recognize inflected forms cleanly
const URDU_SUFFIX_RES = [
  /وں$/,
  /یں$/,
  /اں$/,
  /یا$/,
  /یے$/,
  /ئی$/,
  /ئے$/,
  /نی$/,
  /نا$/,
  /نے$/,
  /تا$/,
  /تی$/,
  /تے$/,
  /ین$/,
  /ات$/,
  /گی$/,
  /گا$/,
  /دار$/,
  /کار$/,
];

const ARABIC_SUFFIX_RES = [/ون$/, /ين$/, /ان$/, /ها$/, /هم$/, /هن$/, /كم$/, /نا$/, /تم$/, /وا$/, /ات$/];
const URDU_PREFIX_RES = [/^(?:بے|نا|با|بد|غیر|ہم|خوش|لا|کم|خود|ذی)/];

export function isKnownRtlWord(rawToken: string): boolean {
  const norm = normalizeRtlDictToken(rawToken);
  if (norm.length < 2) return false;
  if (URDU_DICTIONARY.has(norm) || ARABIC_DICTIONARY.has(norm)) return true;

  // Strip common Arabic definite article "ال" or combined "وال/بال/لال/کال/فال/ول/فل"
  if (/^(?:ال|وال|بال|لال|کال|فال)/.test(norm) && norm.length >= 4) {
    const stem = norm.replace(/^(?:وال|بال|لال|کال|فال|ال)/, "");
    if (stem.length >= 2 && (URDU_DICTIONARY.has(stem) || ARABIC_DICTIONARY.has(stem))) return true;
  }
  // Strip 1-2 char Arabic prepositions/conjunctions (و, ب, ل, ف, ك, س, ی, ت, ن, وب, لل, فل, ول)
  if (/^(?:وب|لل|فل|ول|[وبلفکسيتن])/.test(norm) && norm.length >= 4) {
    const stem1 = norm.slice(1);
    if (URDU_DICTIONARY.has(stem1) || ARABIC_DICTIONARY.has(stem1)) return true;
    const stem2 = norm.slice(2);
    if (norm.length >= 5 && (URDU_DICTIONARY.has(stem2) || ARABIC_DICTIONARY.has(stem2))) return true;
    if (stem1.startsWith("ال") && stem1.length >= 4) {
      const s = stem1.slice(2);
      if (URDU_DICTIONARY.has(s) || ARABIC_DICTIONARY.has(s)) return true;
    }
  }
  // Strip common Urdu prefixes
  for (const pre of URDU_PREFIX_RES) {
    if (pre.test(norm) && norm.length >= 5) {
      const stem = norm.replace(pre, "");
      if (stem.length >= 2 && (URDU_DICTIONARY.has(stem) || ARABIC_DICTIONARY.has(stem))) return true;
    }
  }
  // Strip common Urdu / Arabic suffixes
  for (const re of URDU_SUFFIX_RES) {
    if (re.test(norm) && norm.length >= 4) {
      const stem = norm.replace(re, "");
      if (stem.length >= 2 && (URDU_DICTIONARY.has(stem) || ARABIC_DICTIONARY.has(stem))) {
        return true;
      }
    }
  }
  for (const re of ARABIC_SUFFIX_RES) {
    if (re.test(norm) && norm.length >= 4) {
      const stem = norm.replace(re, "");
      if (stem.length >= 2 && (ARABIC_DICTIONARY.has(stem) || URDU_DICTIONARY.has(stem))) {
        return true;
      }
    }
  }
  return false;
}

export function isKnownEnglishWord(rawToken: string): boolean {
  const clean = rawToken.toLowerCase().replace(/[^a-z]/g, "");
  if (!clean) return false;
  if (ENGLISH_DICTIONARY.has(clean)) return true;
  if (clean.length >= 4 && clean.endsWith("s") && ENGLISH_DICTIONARY.has(clean.slice(0, -1))) {
    return true;
  }
  if (clean.length >= 5 && clean.endsWith("es") && ENGLISH_DICTIONARY.has(clean.slice(0, -2))) {
    return true;
  }
  if (clean.length >= 5 && clean.endsWith("ed") && ENGLISH_DICTIONARY.has(clean.slice(0, -2))) {
    return true;
  }
  if (clean.length >= 5 && clean.endsWith("ly") && ENGLISH_DICTIONARY.has(clean.slice(0, -2))) {
    return true;
  }
  if (clean.length >= 5 && clean.endsWith("er") && ENGLISH_DICTIONARY.has(clean.slice(0, -2))) {
    return true;
  }
  if (clean.length >= 5 && clean.endsWith("ing") && ENGLISH_DICTIONARY.has(clean.slice(0, -3))) {
    return true;
  }
  if (
    clean.length >= 6 &&
    /(?:tion|ment|ness|able|ful|less)$/.test(clean) &&
    ENGLISH_DICTIONARY.has(clean.replace(/(?:tion|ment|ness|able|ful|less)$/, ""))
  ) {
    return true;
  }
  return false;
}

export function shouldUnderlineLowConfidenceWord(
  rawText: string,
  confidence: number | undefined
): boolean {
  const conf = typeof confidence === "number" ? confidence : 0;
  if (conf >= 30) return false;
  const trimmed = (rawText || "").trim();
  if (!trimmed) return false;
  if (conf >= 12 && !/[0-9\u0660-\u0669\u06F0-\u06F9]/.test(trimmed)) {
    if (isKnownRtlWord(trimmed) || isKnownEnglishWord(trimmed)) {
      return false;
    }
  }
  return conf < 26 || conf < 12;
}

function isPlausibleEnglishWord(cleanAlpha: string): boolean {
  if (!cleanAlpha) return false;
  if (isKnownEnglishWord(cleanAlpha)) return true;
  if (cleanAlpha.length === 1) return cleanAlpha === "a" || cleanAlpha === "i";
  // Must contain at least one vowel (y counts for 3+ chars)
  const hasVowel =
    cleanAlpha.length <= 2
      ? /[aeiouAEIOU]/.test(cleanAlpha)
      : /[aeiouyAEIOUY]/.test(cleanAlpha);
  if (!hasVowel) return false;
  // Reject unnatural consonant clusters >= 5 or mixed internal case garbage like "tiie", "turvyt" (Wait: "tiie" has vowels, check triple same char or crazy shape)
  if (/([a-zA-Z])\1\1/.test(cleanAlpha)) return false;
  if (/[bcdfghjklmnpqrstvwxz]{5,}/i.test(cleanAlpha)) return false;
  if (cleanAlpha.length >= 3 && /^[a-z]+[A-Z][a-z]*/.test(cleanAlpha)) return false;
  // Short 2-letter unknown uppercase/mixed tokens ("Lh", "Su", "ef", "eh", "yy", "ti") are classic OCR garbage
  if (cleanAlpha.length === 2 && !/^(an|as|at|be|by|do|go|he|if|in|is|it|me|my|no|of|ok|on|or|so|to|up|us|we|mr|dr|ms|al)$/i.test(cleanAlpha)) {
    return false;
  }
  // Short 3-4 letter unknown ALL-CAPS tokens ("LILI", "LLU", "EMSA", "BANS", "APE") on non-English scans
  if (cleanAlpha.length <= 4 && /^[A-Z]+$/.test(cleanAlpha)) {
    return false;
  }
  return cleanAlpha.length >= 3;
}

export interface ScoreOcrQualityInput {
  text: string;
  wordConfidences?: number[];
  pageConfidence?: number;
  expectedImageScript?: DetectedImageScript;
  languageHint?: LanguageCode | OcrLanguageOverride;
  expectedLineBands?: number;
  recognizedLines?: number;
  sourceEngine?: string;
  isPerLineMode?: boolean;
}

/**
 * Computes multi-signal OCR quality score (0..100) + Garbage Gate decision.
 * Prevents gibberish OCR from being treated as success or read aloud by TTS.
 */
export function scoreOcrQuality(
  input: ScoreOcrQualityInput
): OcrQualityBreakdown {
  const raw = normalizeArabicPresentationForms(input.text || "").trim();
  const { cleanText } = partitionWatermarkAndUrlLines(raw, true);
  const evalText = cleanText || raw;

  if (!evalText) {
    return {
      passed: false,
      qualityScore: 0,
      meanConfidence: 0,
      dictionaryMatchRatio: 0,
      scriptConsistency: 0,
      charPlausibility: 0,
      arabicScriptShare: 0,
      latinScriptShare: 0,
      tokenCount: 0,
      matchedTokenCount: 0,
      failureReasons: ["empty_text"],
    };
  }

  const arabicChars = (
    evalText.match(/[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/g) ||
    []
  ).length;
  const latinChars = (evalText.match(/[A-Za-z]/g) || []).length;
  const totalAlphaChars = arabicChars + latinChars;
  const arabicScriptShare =
    totalAlphaChars > 0 ? arabicChars / totalAlphaChars : 0;
  const latinScriptShare =
    totalAlphaChars > 0 ? latinChars / totalAlphaChars : 0;

  // Confidence (0..1)
  const validConfs = (input.wordConfidences || []).filter(
    (c) => Number.isFinite(c) && c >= 0
  );
  const rawConf =
    validConfs.length > 0
      ? validConfs.reduce((s, c) => s + c, 0) / validConfs.length
      : Number.isFinite(input.pageConfidence)
        ? Number(input.pageConfidence)
        : 50;
  const meanConfidence = Math.max(0, Math.min(1, rawConf / 100));
  let medianConfidence = meanConfidence;
  if (validConfs.length > 0) {
    const sortedConfs = [...validConfs].sort((a, b) => a - b);
    const medRaw = sortedConfs[Math.floor(sortedConfs.length / 2)];
    medianConfidence = Math.max(0, Math.min(1, medRaw / 100));
  }
  const effectiveConfidence =
    validConfs.length >= 8
      ? Math.min(meanConfidence, (meanConfidence + medianConfidence) * 0.5)
      : meanConfidence;

  // Token evaluation (ignoring pure numbers and punctuation)
  const rawTokens = evalText.split(/\s+/).filter(Boolean);
  const alphaTokens: string[] = [];
  let nonLetterSymbols = 0;

  for (const tok of rawTokens) {
    const bareLetters = tok.replace(/[^\p{L}]/gu, "");
    if (!bareLetters) {
      if (!/^[\d\u0660-\u0669\u06F0-\u06F9.,،۔؟؛:!()«»\-–—/"'[\]]+$/.test(tok)) {
        nonLetterSymbols++;
      }
      continue;
    }
    alphaTokens.push(tok);
  }

  const tokenCount = alphaTokens.length;
  if (tokenCount === 0 || totalAlphaChars < 4) {
    return {
      passed: false,
      qualityScore: 4,
      meanConfidence,
      dictionaryMatchRatio: 0,
      scriptConsistency: 0,
      charPlausibility: 0,
      arabicScriptShare,
      latinScriptShare,
      tokenCount,
      matchedTokenCount: 0,
      failureReasons: ["no_readable_words"],
    };
  }

  let matchedTokenCount = 0;
  let longMatchedCount = 0;
  let plausibleTokens = 0;
  let singleCharFragments = 0;
  let twoCharTokens = 0;
  let unverifiedTwoCharTokens = 0;
  let impossibleInitialRtlCount = 0;
  let mixedDigitLetterCount = 0;

  for (const tok of alphaTokens) {
    const hasRtl = /[\u0600-\u06FF]/.test(tok);
    const latinAlpha = tok.replace(/[^A-Za-z]/g, "");
    const rtlAlpha = stripDiacriticsFromText(tok).replace(/[^\u0600-\u06FF]/g, "");
    const pureLen = Math.max(rtlAlpha.length, latinAlpha.length);
    if (/[\d\u0660-\u0669\u06F0-\u06F9]/.test(tok) && (hasRtl || latinAlpha.length > 0)) {
      mixedDigitLetterCount++;
    }

    // Medial/final-only Urdu letters (ے, ں) or standalone harakat cannot start real words
    // Note: U+06BE (ھ) is intentionally excluded since Urdu OCR frequently outputs initial ھ (e.g. ھم، ھوا، ھیں)
    const trimmedTok = tok.replace(/^[^\p{L}\u064B-\u065F\u0670]+/u, "");
    const hasImpossibleInitial =
      hasRtl && /^[\u06D2\u06BA\u064B-\u065F\u0670]/.test(trimmedTok);
    if (hasImpossibleInitial) {
      impossibleInitialRtlCount++;
    }

    if (pureLen === 1) {
      // Valid single-letter words: Urdu/Arabic "و", English "a"/"I"
      if (!hasImpossibleInitial && (tok === "و" || /^[aAiI]$/.test(latinAlpha))) {
        matchedTokenCount++;
        plausibleTokens++;
      } else {
        singleCharFragments++;
      }
      continue;
    }

    if (pureLen === 2) {
      twoCharTokens++;
    }

    if (hasRtl && rtlAlpha.length >= latinAlpha.length) {
      const known = !hasImpossibleInitial && isKnownRtlWord(rtlAlpha);
      if (known) {
        matchedTokenCount++;
        if (rtlAlpha.length >= 3) longMatchedCount++;
      } else if (pureLen === 2) {
        unverifiedTwoCharTokens++;
      }
      // Unknown 2-char RTL tokens ("اش", "ہک", "نف", "تس") or impossible initials are Nastaliq OCR fragments;
      // require dictionary confirmation for 2-char RTL words and >=3 chars without weird mixing otherwise.
      const hasRepeatedGarbage = /([\u0600-\u06FF])\1\1/.test(rtlAlpha);
      if (
        !hasImpossibleInitial &&
        (known || (rtlAlpha.length >= 3 && latinAlpha.length === 0 && !hasRepeatedGarbage))
      ) {
        plausibleTokens++;
      }
    } else if (latinAlpha.length > 0) {
      const knownEn = isKnownEnglishWord(latinAlpha);
      if (knownEn) {
        matchedTokenCount++;
        if (latinAlpha.length >= 3) longMatchedCount++;
      } else if (pureLen === 2) {
        unverifiedTwoCharTokens++;
      }
      if (isPlausibleEnglishWord(latinAlpha)) {
        plausibleTokens++;
      }
    }
  }

  const dictionaryMatchRatio = matchedTokenCount / tokenCount;
  const longDictRatio = longMatchedCount / tokenCount;
  const shortOneTwoRatio = (singleCharFragments + twoCharTokens) / tokenCount;
  const unverifiedShortRatio = (singleCharFragments + unverifiedTwoCharTokens) / tokenCount;
  const nonAlphaShare = (rawTokens.length - alphaTokens.length) / Math.max(1, rawTokens.length);
  const mixedDigitLetterRatio = mixedDigitLetterCount / tokenCount;
  const impossibleInitialRatio = impossibleInitialRtlCount / tokenCount;

  const replacementCount = (evalText.match(/[\uFFFD\uE000-\uF8FF]/g) || []).length;
  const replacementPenalty = Math.min(0.8, (replacementCount / Math.max(1, evalText.length)) * 8);
  const fragmentRatio = singleCharFragments / tokenCount;
  const weirdSymbolRatio = nonLetterSymbols / Math.max(1, rawTokens.length);

  let charPlausibility =
    (plausibleTokens / tokenCount) * 0.72 +
    (1 - Math.min(1, fragmentRatio * 1.4)) * 0.18 +
    (1 - Math.min(1, weirdSymbolRatio * 2)) * 0.1 -
    replacementPenalty;

  if (impossibleInitialRatio > 0.03) {
    charPlausibility -= Math.min(0.32, impossibleInitialRatio * 1.6);
  }
  if (shortOneTwoRatio > 0.58) {
    charPlausibility -= Math.min(0.28, (shortOneTwoRatio - 0.58) * 1.25);
  }
  if (mixedDigitLetterRatio >= 0.06) {
    charPlausibility -= Math.min(0.25, mixedDigitLetterRatio * 1.2);
  }

  // Mixed-script inside single tokens or dense Latin consonant/case noise hurts plausibility
  const weirdMixedTokens = alphaTokens.filter(
    (t) => /[A-Za-z]/.test(t) && /[\u0600-\u06FF]/.test(t)
  ).length;
  if (weirdMixedTokens > 0) {
    charPlausibility -= Math.min(0.35, (weirdMixedTokens / tokenCount) * 0.6);
  }
  charPlausibility = Math.max(0, Math.min(1, charPlausibility));

  // Script consistency against BOTH user/book language hint AND image-pixel script
  let scriptConsistency = 1;
  const failureReasons: string[] = [];

  const expectArabicScript =
    input.languageHint === "ur" ||
    input.languageHint === "ar" ||
    input.expectedImageScript === "arabic_script";
  const expectLatinScript =
    input.languageHint === "en" || input.expectedImageScript === "latin";

  const latinAlphaTokens = alphaTokens.filter(
    (t) => t.replace(/[^A-Za-z]/g, "").length >= 2 && /[\u0600-\u06FF]/.test(t) === false
  );
  const knownLatinTokenCount = latinAlphaTokens.filter((t) =>
    isKnownEnglishWord(t.replace(/[^A-Za-z]/g, ""))
  ).length;
  const latinDictHitRatio =
    latinAlphaTokens.length > 0 ? knownLatinTokenCount / latinAlphaTokens.length : 1;

  // Trigger Latin-hallucination failure on Arabic-script pages even when hint is "mixed"
  // if the image pixels are Arabic script OR the embedded Latin tokens are almost all non-dictionary junk.
  const embeddedLatinNoiseInRtl =
    expectArabicScript &&
    arabicChars >= 12 &&
    latinAlphaTokens.length >= 3 &&
    (input.expectedImageScript === "arabic_script"
      ? latinScriptShare >= 0.12 && latinDictHitRatio < 0.45
      : input.languageHint !== "mixed" && input.expectedImageScript !== "mixed"
        ? latinScriptShare >= 0.14 && latinDictHitRatio < 0.45
        : latinScriptShare >= 0.18 && latinDictHitRatio < 0.25);

  if (expectArabicScript) {
    scriptConsistency = arabicScriptShare;
    if (arabicScriptShare < 0.45 && latinScriptShare >= 0.45) {
      scriptConsistency = Math.min(0.15, arabicScriptShare * 0.25);
      failureReasons.push("script_mismatch_latin_on_arabic_page");
    } else if (embeddedLatinNoiseInRtl) {
      scriptConsistency = Math.min(scriptConsistency, 0.25);
      failureReasons.push("latin_hallucination_in_rtl_page");
    }
  } else if (expectLatinScript && input.expectedImageScript !== "mixed") {
    scriptConsistency = latinScriptShare;
    if (latinScriptShare < 0.45 && arabicScriptShare >= 0.45) {
      scriptConsistency = Math.min(0.25, latinScriptShare * 0.4);
      failureReasons.push("script_mismatch_arabic_on_latin_page");
    }
  }

  // Weighted composite score 0..100
  let rawScore =
    (meanConfidence * 0.3 +
      dictionaryMatchRatio * 0.28 +
      scriptConsistency * 0.22 +
      charPlausibility * 0.2) *
    100;

  if (expectArabicScript && arabicScriptShare < 0.45 && tokenCount >= 3) {
    rawScore = Math.min(rawScore, 18);
  }
  if (embeddedLatinNoiseInRtl) {
    rawScore = Math.min(rawScore, 26);
  }
  // Latin-dominated output with near-zero English dictionary hits ("tiie wet tole 6: Lh Laser turvyt")
  if (latinScriptShare >= 0.65 && dictionaryMatchRatio < 0.14 && tokenCount >= 4) {
    rawScore = Math.min(rawScore, 24);
    failureReasons.push("latin_gibberish_low_dictionary_match");
  }
  if (fragmentRatio >= 0.55 && dictionaryMatchRatio < 0.18 && tokenCount >= 5) {
    rawScore = Math.min(rawScore, 26);
    failureReasons.push("excessive_single_char_fragments");
  }

  const expectedBands = input.expectedLineBands ?? 0;
  const recLines = input.recognizedLines ?? 0;
  const hasLineNoiseExplosion =
    expectedBands >= 2 &&
    recLines > Math.max(expectedBands * 2.5, expectedBands + 12) &&
    effectiveConfidence < 0.52 &&
    longDictRatio < 0.08;
  if (hasLineNoiseExplosion) {
    rawScore = Math.min(rawScore, 26);
    failureReasons.push("line_noise_explosion");
  }

  const strongDictBacked =
    matchedTokenCount >= 6 &&
    dictionaryMatchRatio >= 0.22 &&
    longMatchedCount >= 3;

  if (
    tokenCount >= 12 &&
    !strongDictBacked &&
    unverifiedShortRatio >= 0.54 &&
    shortOneTwoRatio >= 0.62 &&
    longDictRatio < 0.08 &&
    dictionaryMatchRatio < 0.22 &&
    effectiveConfidence < 0.54
  ) {
    rawScore = Math.min(rawScore, 28);
    failureReasons.push("excessive_short_fragments");
  }

  if (
    rawTokens.length >= 12 &&
    !strongDictBacked &&
    dictionaryMatchRatio < 0.22 &&
    nonAlphaShare >= 0.24 &&
    (mixedDigitLetterRatio >= 0.08 || unverifiedShortRatio >= 0.52) &&
    effectiveConfidence < 0.54
  ) {
    rawScore = Math.min(rawScore, 26);
    failureReasons.push("noisy_symbols_and_digits");
  }

  const isStructuredVision = Boolean(input.sourceEngine?.includes("gemini-vision"));

  const isReadablePureRtl =
    arabicScriptShare >= 0.82 &&
    tokenCount >= 10 &&
    matchedTokenCount >= 4 &&
    longMatchedCount >= 2 &&
    dictionaryMatchRatio >= 0.14 &&
    charPlausibility >= 0.52 &&
    effectiveConfidence >= 0.18 &&
    fragmentRatio < 0.48 &&
    unverifiedShortRatio < 0.56 &&
    impossibleInitialRatio < 0.1 &&
    !hasLineNoiseExplosion &&
    !embeddedLatinNoiseInRtl;

  const isReadableShortOrMixed =
    tokenCount >= 4 &&
    matchedTokenCount >= 2 &&
    (longMatchedCount >= 2 || (isStructuredVision && matchedTokenCount >= 2)) &&
    dictionaryMatchRatio >= 0.13 &&
    charPlausibility >= 0.5 &&
    effectiveConfidence >= 0.2 &&
    fragmentRatio < 0.48 &&
    unverifiedShortRatio < 0.54 &&
    impossibleInitialRatio < 0.1 &&
    rawScore >= 36 &&
    !hasLineNoiseExplosion &&
    !embeddedLatinNoiseInRtl;

  const isReadableEnglish =
    latinScriptShare >= 0.7 &&
    ((tokenCount >= 6 &&
      matchedTokenCount >= 3 &&
      longMatchedCount >= 2 &&
      dictionaryMatchRatio >= 0.12 &&
      charPlausibility >= 0.55 &&
      effectiveConfidence >= 0.24 &&
      latinDictHitRatio >= 0.12 &&
      rawScore >= 38) ||
      (tokenCount >= 3 &&
        matchedTokenCount >= 2 &&
        charPlausibility >= 0.55 &&
        effectiveConfidence >= 0.26 &&
        latinDictHitRatio >= 0.24 &&
        rawScore >= 40)) &&
    !hasLineNoiseExplosion;

  const isDictionaryBackedShortOrTitle =
    tokenCount >= 3 &&
    matchedTokenCount >= 3 &&
    dictionaryMatchRatio >= 0.26 &&
    rawScore >= 36 &&
    impossibleInitialRatio < 0.12 &&
    !hasLineNoiseExplosion &&
    !embeddedLatinNoiseInRtl;

  const isVisionVerifiedPage =
    isStructuredVision &&
    tokenCount >= 2 &&
    charPlausibility >= 0.5 &&
    impossibleInitialRatio < 0.12 &&
    !embeddedLatinNoiseInRtl;

  if (
    ((effectiveConfidence < 0.24 && dictionaryMatchRatio < 0.18) ||
      (effectiveConfidence < 0.2 && (longDictRatio < 0.04 || unverifiedShortRatio >= 0.58))) &&
    !isReadablePureRtl &&
    !isReadableShortOrMixed &&
    !isReadableEnglish &&
    !isDictionaryBackedShortOrTitle &&
    !isVisionVerifiedPage
  ) {
    rawScore = Math.min(rawScore, 30);
    failureReasons.push("very_low_ocr_confidence");
  }

  const qualityScore = Math.max(0, Math.min(100, Math.round(rawScore)));

  const hasScriptFailure = failureReasons.some(
    (r) =>
      r.startsWith("script_mismatch") ||
      r === "latin_hallucination_in_rtl_page" ||
      r === "latin_gibberish_low_dictionary_match" ||
      r === "line_noise_explosion" ||
      r === "excessive_short_fragments" ||
      r === "noisy_symbols_and_digits"
  );
  const passed =
    !hasScriptFailure &&
    ((qualityScore >= 40 &&
      charPlausibility >= 0.45 &&
      !(tokenCount >= 6 && dictionaryMatchRatio < 0.14 && !(meanConfidence >= 0.62 && charPlausibility >= 0.68))) ||
      isReadablePureRtl ||
      isReadableShortOrMixed ||
      isReadableEnglish ||
      isDictionaryBackedShortOrTitle ||
      isVisionVerifiedPage);

  if (!passed && failureReasons.length === 0) {
    if (dictionaryMatchRatio < 0.14) failureReasons.push("low_dictionary_coverage");
    if (charPlausibility < 0.45) failureReasons.push("implausible_characters");
    if (meanConfidence < 0.35) failureReasons.push("low_confidence");
    if (failureReasons.length === 0) failureReasons.push("below_quality_threshold");
  }

  return {
    passed,
    qualityScore,
    meanConfidence: Number(meanConfidence.toFixed(3)),
    dictionaryMatchRatio: Number(dictionaryMatchRatio.toFixed(3)),
    scriptConsistency: Number(scriptConsistency.toFixed(3)),
    charPlausibility: Number(charPlausibility.toFixed(3)),
    arabicScriptShare: Number(arabicScriptShare.toFixed(3)),
    latinScriptShare: Number(latinScriptShare.toFixed(3)),
    tokenCount,
    matchedTokenCount,
    failureReasons,
  };
}

export interface OcrCoverageEvaluation {
  coverageRatio: number; // 0..1
  expectedLineBands: number;
  recognizedLines: number;
  possiblyIncomplete: boolean;
  overFragmented: boolean;
  missingRegions: Array<{ y0Pct: number; y1Pct: number }>;
}

/**
 * Compares image pixel ink bands (`lineBands`) against recognized OCR blocks/lines
 * to detect missing vertical regions (e.g. bottom half omitted by layout segmentation).
 */
export function evaluateOcrCoverage(input: {
  lineBands: Array<{ y0: number; y1: number; x0?: number; x1?: number }>;
  blocks: Array<{
    bbox: { x0: number; y0: number; x1: number; y1: number };
    lines?: Array<{ text: string; bbox: { x0: number; y0: number; x1: number; y1: number } }>;
  }>;
  pageHeightPx: number;
  text: string;
}): OcrCoverageEvaluation {
  const pageH = Math.max(1, input.pageHeightPx);
  // Ignore oversized non-prose illustration/seal/border-frame bands (>15% page height) so decorative plates don't trigger incomplete-coverage warnings
  const proseBands = (input.lineBands || []).filter(
    (b) => b.y1 > b.y0 && b.y1 - b.y0 <= pageH * 0.15
  );
  const bands =
    proseBands.length > 0
      ? proseBands
      : (input.lineBands || []).filter((b) => b.y1 > b.y0 && b.y1 - b.y0 <= pageH * 0.25);
  const expectedLineBands = bands.length;

  const recognizedBoxes: Array<{ y0: number; y1: number }> = [];
  for (const b of input.blocks || []) {
    if (b.lines && b.lines.length > 0) {
      for (const l of b.lines) {
        if (l.text.trim()) recognizedBoxes.push({ y0: l.bbox.y0, y1: l.bbox.y1 });
      }
    } else {
      recognizedBoxes.push({ y0: b.bbox.y0, y1: b.bbox.y1 });
    }
  }
  const recognizedLines = Math.max(
    recognizedBoxes.length,
    (input.text || "").split("\n").filter((l) => l.trim().length > 0).length
  );

  if (expectedLineBands === 0) {
    return {
      coverageRatio: recognizedLines > 0 ? 1 : 0,
      expectedLineBands: 0,
      recognizedLines,
      possiblyIncomplete: false,
      overFragmented: false,
      missingRegions: [],
    };
  }

  let matchedBands = 0;
  const missingBands: Array<{ y0Pct: number; y1Pct: number }> = [];

  for (const band of bands) {
    const normY0 = Math.max(0, Math.min(1, band.y0 / pageH));
    const normY1 = Math.max(normY0, Math.min(1, band.y1 / pageH));
    const pad = 0.018;
    const hit = recognizedBoxes.some(
      (rb) => Math.min(normY1 + pad, rb.y1) > Math.max(normY0 - pad, rb.y0)
    );
    if (hit) {
      matchedBands++;
    } else {
      missingBands.push({
        y0Pct: Number((normY0 * 100).toFixed(1)),
        y1Pct: Number((normY1 * 100).toFixed(1)),
      });
    }
  }

  const bandMatchRatio = matchedBands / expectedLineBands;
  const lineCountRatio = Math.min(1, recognizedLines / expectedLineBands);
  const coverageRatio = Number(
    Math.max(bandMatchRatio, Math.min(1, bandMatchRatio * 0.65 + lineCountRatio * 0.35)).toFixed(3)
  );

  // Merge adjacent missing bands into contiguous vertical regions
  const missingRegions: Array<{ y0Pct: number; y1Pct: number }> = [];
  for (const m of missingBands) {
    const prev = missingRegions[missingRegions.length - 1];
    if (prev && m.y0Pct - prev.y1Pct <= 4.5) {
      prev.y1Pct = Math.max(prev.y1Pct, m.y1Pct);
    } else {
      missingRegions.push({ ...m });
    }
  }

  const possiblyIncomplete =
    (expectedLineBands >= 6 && coverageRatio < 0.62) ||
    (expectedLineBands >= 9 && recognizedLines < expectedLineBands * 0.5);

  const overFragmented =
    expectedLineBands >= 2 &&
    recognizedLines > Math.max(expectedLineBands * 2.4, expectedLineBands + 12);

  return {
    coverageRatio,
    expectedLineBands,
    recognizedLines,
    possiblyIncomplete,
    overFragmented,
    missingRegions,
  };
}
