# Trackdoc

ระบบรับส่งเอกสารสำหรับ CS เอกมัยและ Shipping แหลมฉบัง

## ส่วนประกอบ

- ChatGPT Sites ให้บริการเว็บและ API ผ่าน Vinext
- Supabase จัดการล็อกอินและฐานข้อมูลของเอกสาร
- R2 ของ Sites เก็บรูปแบบส่วนตัว ขอรูปผ่าน API ที่ตรวจสิทธิ์
- ฐานข้อมูลมีการตรวจสิทธิ์ระดับแถว การรับเอกสารและประวัติถูกบันทึกในธุรกรรมเดียว

## ตั้งค่าเมื่อต้องเปิดให้ทีมใช้จริง

1. ตั้ง Site URL และ redirect ของ Supabase Auth เป็น URL เว็บ Trackdoc ตามหน้าการตั้งค่า URL Configuration ปิด Allow new users to sign up ใน Supabase Auth และตั้ง SMTP จากโดเมนที่บริษัทอนุมัติ
2. ให้ผู้ดูแล Supabase จัดบัญชี Admin คนแรก แล้วเชื่อม UUID ของบัญชีนั้นในตาราง staff_profiles ด้วยบทบาท admin และ active เท่ากับ true
3. ทดสอบอีเมลเชิญและลืมรหัสผ่านกับบัญชีทดสอบที่ได้รับอนุญาต
4. สำรอง Postgres และข้อมูลบัญชีจาก Supabase แยกจากรูปใน R2 จัดเก็บสำเนาแบบเข้ารหัสและทดสอบกู้ก่อนนำข้อมูลลูกค้าจริงเข้า
5. ใช้เหตุการณ์รับเอกสารและเลขอ้างอิงเทียบรายการจริงระหว่างทดลองใช้ ก่อนใช้แทนวิธีรับส่งเดิม

## ค่ารันไทม์

ตั้ง SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY และ TRACKDOC_FILE_PROOF ใน Sites เท่านั้น
ฐานข้อมูลเก็บแฮชของ TRACKDOC_FILE_PROOF ใน trackdoc_private.file_configuration
ฟังก์ชัน staff-invite ใช้ Auth Admin credential ใน Supabase Edge Runtime

## ออกแบบ

ใช้แนว Dispatch Ledger พื้นสีอ่อนกับแถบเมนูเขียวหมึก มาร์กสีส้มอิฐเฉพาะงานค้าง
ใช้ผลจาก UI UX Pro Max สำหรับตารางที่สแกนง่าย โครงตอบสนอง การเข้าถึง และสถานะอัปโหลดที่แก้เฉพาะจุด
ใช้ Anthropic frontend-design รีวิวให้หน้าคิวและฟอร์มผูกกับงานจริงและลดส่วนตกแต่งเกินจำเป็น

## สรุปเข้า LINE ทุกเช้า

- เก็บ Channel Access Token, Channel Secret, Group ID และ TRACKDOC_LINE_DIGEST_SECRET ไว้ใน Sites runtime secrets
- ตั้ง TRACKDOC_LINE_MODE เป็น test แล้วเปิด **จัดการเอกสาร → สรุป LINE รอบ 08:00 น. → ส่งรายการจำลอง** เพื่อส่งเอกสารจำลอง 1 รายการพร้อมรูป 2 ใบในการทดสอบ
- หลังยืนยันกลุ่ม Shipping ให้ตั้ง TRACKDOC_LINE_GROUP_ID ของกลุ่มจริง, TRACKDOC_LINE_START_DAY เป็นวันที่เริ่มเก็บเอกสาร (YYYY-MM-DD ตามเวลาไทย) และ TRACKDOC_LINE_MODE เป็น live
- ใช้ 06-line-digest.sql, 07-line-digest-cron.sql และ 08-line-digest-transport.sql แล้วติดตั้ง Supabase Edge Function `line-digest` โดยให้ Vault มีค่า trackdoc_line_digest_secret ตรงกับ Sites และบันทึก SHA-256 ของค่านั้นใน trackdoc_private.line_digest_config
- ถ้าต้องค้นรหัสของกลุ่มใหม่ ให้ตั้งค่าลับ TRACKDOC_LINE_PAIR_CODE แบบสุ่ม ใส่ webhook URL /api/track/line/webhook ใน LINE Developers แล้วส่ง trackdoc connect ตามด้วยรหัสจากกลุ่มนั้น คัดลอกรหัสกลุ่มจากหน้าแอดมินและลบค่าจับคู่เมื่อเสร็จ
- ใช้ TRACKDOC_LINE_MODE=off เพื่อพักการส่งรายวัน สรุปจะไม่นำรอบเก่ามาส่งย้อนหลังอัตโนมัติ
