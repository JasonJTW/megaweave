
/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;
/*!40101 SET @OLD_CHARACTER_SET_RESULTS=@@CHARACTER_SET_RESULTS */;
/*!40101 SET @OLD_COLLATION_CONNECTION=@@COLLATION_CONNECTION */;
/*!50503 SET NAMES utf8mb4 */;
/*!40103 SET @OLD_TIME_ZONE=@@TIME_ZONE */;
/*!40103 SET TIME_ZONE='+00:00' */;
/*!40014 SET @OLD_UNIQUE_CHECKS=@@UNIQUE_CHECKS, UNIQUE_CHECKS=0 */;
/*!40014 SET @OLD_FOREIGN_KEY_CHECKS=@@FOREIGN_KEY_CHECKS, FOREIGN_KEY_CHECKS=0 */;
/*!40101 SET @OLD_SQL_MODE=@@SQL_MODE, SQL_MODE='NO_AUTO_VALUE_ON_ZERO' */;
/*!40111 SET @OLD_SQL_NOTES=@@SQL_NOTES, SQL_NOTES=0 */;
-- posts.idx_search is an ngram index; the default stopwords would drop every bigram
-- containing a stopword such as `a` or `i` (see migrations/20261114000001_posts_search_ngram.sql).
SET SESSION innodb_ft_enable_stopword = OFF;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `categories` (
  `id` int NOT NULL AUTO_INCREMENT,
  `name` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `name_en` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `description` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
  `status` enum('active','inactive') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT 'active',
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `name` (`name`),
  KEY `idx_status` (`status`),
  KEY `idx_name` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `comment_edit_history` (
  `id` int NOT NULL AUTO_INCREMENT,
  `comment_id` bigint unsigned NOT NULL,
  `old_content` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `new_content` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `edited_by` bigint unsigned NOT NULL,
  `edited_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_comment_id` (`comment_id`),
  KEY `idx_edited_at` (`edited_at`),
  KEY `comment_edit_history_ibfk_2` (`edited_by`),
  CONSTRAINT `comment_edit_history_ibfk_1` FOREIGN KEY (`comment_id`) REFERENCES `comments` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `comment_edit_history_ibfk_2` FOREIGN KEY (`edited_by`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `comment_likes` (
  `id` int NOT NULL AUTO_INCREMENT,
  `comment_id` bigint unsigned NOT NULL,
  `user_id` bigint unsigned NOT NULL,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `unique_comment_like` (`comment_id`,`user_id`),
  KEY `idx_comment_id` (`comment_id`),
  KEY `idx_user_id` (`user_id`),
  CONSTRAINT `comment_likes_ibfk_1` FOREIGN KEY (`comment_id`) REFERENCES `comments` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `comment_likes_ibfk_2` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 */ /*!50003 TRIGGER `after_comment_like_insert_stats` AFTER INSERT ON `comment_likes` FOR EACH ROW BEGIN
    UPDATE comments SET like_count = like_count + 1 
    WHERE id = NEW.comment_id;
END */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 */ /*!50003 TRIGGER `after_comment_like_delete_stats` AFTER DELETE ON `comment_likes` FOR EACH ROW BEGIN
    UPDATE comments SET like_count = like_count - 1 
    WHERE id = OLD.comment_id;
END */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `comment_mentions` (
  `id` int NOT NULL AUTO_INCREMENT,
  `comment_id` bigint unsigned NOT NULL,
  `mentioned_user_id` bigint unsigned NOT NULL,
  `mentioning_user_id` bigint unsigned NOT NULL,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `unique_mention` (`comment_id`,`mentioned_user_id`),
  KEY `idx_mentioned_user` (`mentioned_user_id`),
  KEY `idx_comment_id` (`comment_id`),
  KEY `comment_mentions_ibfk_3` (`mentioning_user_id`),
  CONSTRAINT `comment_mentions_ibfk_1` FOREIGN KEY (`comment_id`) REFERENCES `comments` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `comment_mentions_ibfk_2` FOREIGN KEY (`mentioned_user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `comment_mentions_ibfk_3` FOREIGN KEY (`mentioning_user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `comment_notifications` (
  `id` int NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `comment_id` bigint unsigned NOT NULL,
  `trigger_user_id` bigint unsigned NOT NULL,
  `type` enum('reply','mention','like') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `is_read` tinyint(1) DEFAULT '0',
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_user_id_read` (`user_id`,`is_read`),
  KEY `idx_created_at` (`created_at`),
  KEY `comment_notifications_ibfk_3` (`trigger_user_id`),
  KEY `comment_notifications_ibfk_2` (`comment_id`),
  CONSTRAINT `comment_notifications_ibfk_1` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `comment_notifications_ibfk_2` FOREIGN KEY (`comment_id`) REFERENCES `comments` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `comment_notifications_ibfk_3` FOREIGN KEY (`trigger_user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `comments` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `post_id` bigint unsigned NOT NULL,
  `item_id` bigint unsigned DEFAULT NULL,
  `parent_id` bigint unsigned DEFAULT NULL,
  `user_id` bigint unsigned NOT NULL,
  `content` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `is_deleted` tinyint(1) DEFAULT '0',
  `deleted_at` timestamp NULL DEFAULT NULL,
  `like_count` int DEFAULT '0',
  `reply_count` int DEFAULT '0',
  `depth` int DEFAULT '0',
  `path` varchar(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT '',
  `root_id` bigint unsigned DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_post_id` (`post_id`),
  KEY `idx_parent_id` (`parent_id`),
  KEY `idx_user_id` (`user_id`),
  KEY `idx_root_id` (`root_id`),
  KEY `idx_created_at` (`created_at`),
  KEY `idx_path` (`path`),
  KEY `idx_post_parent_created` (`post_id`,`parent_id`,`created_at`),
  KEY `idx_item_id` (`item_id`),
  CONSTRAINT `comments_ibfk_1` FOREIGN KEY (`post_id`) REFERENCES `posts` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `comments_ibfk_2` FOREIGN KEY (`parent_id`) REFERENCES `comments` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `comments_ibfk_3` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `comments_ibfk_4` FOREIGN KEY (`root_id`) REFERENCES `comments` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `comments_ibfk_5` FOREIGN KEY (`item_id`) REFERENCES `items` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 */ /*!50003 TRIGGER `after_comment_insert_stats` AFTER INSERT ON `comments` FOR EACH ROW BEGIN
    UPDATE posts SET comment_count = comment_count + 1 
    WHERE id = NEW.post_id;
END */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb4 */ ;
/*!50003 SET character_set_results = utf8mb4 */ ;
/*!50003 SET collation_connection  = utf8mb4_unicode_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'IGNORE_SPACE,ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 */ /*!50003 TRIGGER `after_comment_delete_stats` AFTER UPDATE ON `comments` FOR EACH ROW BEGIN
    IF NEW.is_deleted = 1 AND OLD.is_deleted = 0 THEN
        UPDATE posts SET comment_count = comment_count - 1 
        WHERE id = NEW.post_id;
    END IF;
END */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `conditions` (
  `id` int NOT NULL AUTO_INCREMENT,
  `level` tinyint NOT NULL,
  `name` varchar(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `description` varchar(200) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `status` enum('active','inactive') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT 'active',
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `level` (`level`),
  KEY `idx_conditions_level` (`level`),
  KEY `idx_conditions_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `conversation_users` (
  `conversation_id` bigint unsigned NOT NULL,
  `user_id` bigint unsigned NOT NULL,
  `last_read_message_id` bigint unsigned DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`conversation_id`,`user_id`),
  KEY `fk_cu_last_message` (`last_read_message_id`),
  KEY `idx_cu_user` (`user_id`),
  CONSTRAINT `fk_cu_conversation` FOREIGN KEY (`conversation_id`) REFERENCES `conversations` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_cu_last_message` FOREIGN KEY (`last_read_message_id`) REFERENCES `messages` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_cu_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `conversations` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user1_id` bigint unsigned NOT NULL,
  `user2_id` bigint unsigned NOT NULL,
  `org_id` bigint unsigned DEFAULT NULL,
  `org_user_id` bigint unsigned DEFAULT NULL,
  `org_key` bigint unsigned GENERATED ALWAYS AS (ifnull(`org_id`,0)) STORED,
  `last_message_at` datetime DEFAULT CURRENT_TIMESTAMP,
  `created_at` datetime DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `last_message_id` bigint unsigned DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `idx_conversation_users_org` (`user1_id`,`user2_id`,`org_key`),
  KEY `idx_conversations_org` (`org_id`),
  KEY `idx_last_message_at` (`last_message_at`),
  KEY `fk_conv_user2` (`user2_id`),
  KEY `last_message_id` (`last_message_id`),
  CONSTRAINT `fk_conv_last_message` FOREIGN KEY (`last_message_id`) REFERENCES `messages` (`id`) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `fk_conv_user1` FOREIGN KEY (`user1_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_conv_user2` FOREIGN KEY (`user2_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_conv_org` FOREIGN KEY (`org_id`) REFERENCES `organizations` (`id`),
  CONSTRAINT `fk_conv_org_user` FOREIGN KEY (`org_user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `check_conv_org_user` CHECK (((`org_id` is null) = (`org_user_id` is null))),
  CONSTRAINT `check_user_order` CHECK ((`user1_id` < `user2_id`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `delivery_order_events` (
  `id` bigint NOT NULL AUTO_INCREMENT COMMENT '事件記錄主鍵 ID',
  `delivery_order_id` int NOT NULL COMMENT '關聯之外送訂單 ID (delivery_orders.id)',
  `event_id` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT 'Lalamove 事件唯一識別碼',
  `event_status` varchar(50) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '事件狀態 (如 ORDER_PLACED, DRIVER_ASSIGNED, ORDER_PICKED_UP 等)',
  `raw_payload` json NOT NULL COMMENT '收到之完整事件 JSON 內容',
  `received_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP COMMENT '事件接收時間',
  PRIMARY KEY (`id`),
  UNIQUE KEY `event_id` (`event_id`),
  KEY `idx_delivery_order_id` (`delivery_order_id`),
  CONSTRAINT `delivery_order_events_ibfk_1` FOREIGN KEY (`delivery_order_id`) REFERENCES `delivery_orders` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='外送訂單事件歷史紀錄表';
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `delivery_orders` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '外送訂單主鍵 ID',
  `user_id` int NOT NULL COMMENT '建立訂單的使用者 ID',
  `payment_id` int DEFAULT NULL COMMENT '關聯的金流交易 ID (payments.id)',
  `post_id` int DEFAULT NULL COMMENT '關聯的刊登貼文/商品 ID',
  `weave_id` bigint unsigned DEFAULT NULL COMMENT '這張外送單服務的 Weave（兩造可查看）；NULL = 舊單無法唯一對應',
  `pickup_location_id` bigint unsigned NOT NULL COMMENT '取件地點 ID (locations.id)',
  `pickup_address_snapshot` text COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '取件地址快照文字',
  `pickup_remarks` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '取件備註 (如樓層、門禁)',
  `dropoff_location_id` bigint unsigned NOT NULL COMMENT '送件地點 ID (locations.id)',
  `dropoff_address_snapshot` text COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '送件地址快照文字',
  `dropoff_remarks` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '送件備註 (如收件注意事項)',
  `sender_name` varchar(100) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '寄件人姓名',
  `sender_phone` varchar(50) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '寄件人電話',
  `recipient_name` varchar(100) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '收件人姓名',
  `recipient_phone` varchar(50) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '收件人電話',
  `service_type` varchar(50) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT 'Lalamove 服務車型 (如 MOTORCYCLE, SEDAN, SUV, 1.75T_VAN 等)',
  `quotation_id` varchar(100) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT 'Lalamove 報價單 ID',
  `lalamove_order_id` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT 'Lalamove 正式下單之訂單編號',
  `share_link` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT 'Lalamove 訂單即時追蹤連結',
  `status` enum('QUOTED','PAYMENT_PENDING','ORDER_PLACING','ASSIGNING_DRIVER','ON_GOING','PICKED_UP','COMPLETED','FAILED','CANCELLED','EXPIRED') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'PAYMENT_PENDING' COMMENT '外送訂單狀態 (QUOTED 已報價, PAYMENT_PENDING 待付款, ORDER_PLACING 下單中, ASSIGNING_DRIVER 配對司機中, ON_GOING 外送中, PICKED_UP 已取件, COMPLETED 已完成, FAILED 失敗, CANCELLED 已取消, EXPIRED 已過期)',
  `fee_total` int NOT NULL COMMENT '運費總額 (新台幣整數)',
  `expires_at` datetime NOT NULL COMMENT '報價有效截止時間',
  `driver_name` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '接單司機姓名',
  `driver_phone` varchar(50) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '接單司機電話',
  `driver_plate_number` varchar(20) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '司機車牌號碼',
  `failure_reason` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '訂單失敗或取消原因說明',
  `refund_due_at` datetime(3) DEFAULT NULL COMMENT '進入可退款狀態（FAILED / EXPIRED / CANCELLED）的時間；對帳 worker 只補退有這個標記的 CANCELLED 單。NULL 的 CANCELLED 是開始退款前的舊單，不回溯退款',
  `raw_webhook_payload` json DEFAULT NULL COMMENT 'Lalamove Webhook 最新推送之原始 Payload (JSON)',
  `status_updated_at` datetime(3) DEFAULT NULL COMMENT '最後套用之 Lalamove 狀態事件時間 (webhook data.updatedAt)；用於丟棄亂序 / 重送的舊事件',
  `dispatch_attempted_at` datetime(3) DEFAULT NULL COMMENT '送出 Lalamove 建單請求的時間；NULL 代表從未送出（可安全重新派單），非 NULL 代表結果可能不明（只能等 webhook 認領）',
  `last_reconciled_at` datetime(3) DEFAULT NULL COMMENT '最後嘗試 Lalamove 對帳的時間；包含狀態未變與查詢失敗，用於輪流檢查進行中訂單',
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP COMMENT '建立時間',
  `updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新時間',
  PRIMARY KEY (`id`),
  UNIQUE KEY `quotation_id` (`quotation_id`),
  UNIQUE KEY `payment_id` (`payment_id`),
  UNIQUE KEY `lalamove_order_id` (`lalamove_order_id`),
  KEY `pickup_location_id` (`pickup_location_id`),
  KEY `dropoff_location_id` (`dropoff_location_id`),
  KEY `idx_user_status` (`user_id`,`status`),
  KEY `idx_expires_at` (`expires_at`),
  KEY `idx_weave_id` (`weave_id`),
  CONSTRAINT `delivery_orders_ibfk_1` FOREIGN KEY (`payment_id`) REFERENCES `payments` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `delivery_orders_ibfk_2` FOREIGN KEY (`pickup_location_id`) REFERENCES `locations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `delivery_orders_ibfk_3` FOREIGN KEY (`dropoff_location_id`) REFERENCES `locations` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='外送訂單表';
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `email_tokens` (
  `token_hash` char(64) NOT NULL COMMENT '信中連結 token 的 SHA-256；明文只在信裡',
  `user_id` bigint unsigned NOT NULL,
  `purpose` varchar(32) NOT NULL COMMENT '例如 verify-email；一個 token 只能用在一種用途',
  `expires_at` datetime(3) NOT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`token_hash`),
  KEY `idx_email_tokens_user_purpose` (`user_id`,`purpose`),
  KEY `idx_email_tokens_expires_at` (`expires_at`),
  CONSTRAINT `fk_email_tokens_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `images` (
  `id` int NOT NULL AUTO_INCREMENT,
  `post_id` bigint unsigned NOT NULL,
  `s3_key` varchar(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `alt_text` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `file_size` int DEFAULT NULL,
  `mime_type` varchar(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `width` int DEFAULT NULL,
  `height` int DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_post_id` (`post_id`),
  KEY `idx_created_at` (`created_at`),
  CONSTRAINT `images_ibfk_1` FOREIGN KEY (`post_id`) REFERENCES `posts` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `items` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `post_id` bigint unsigned NOT NULL,
  `title` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `quantity` int DEFAULT '1',
  `reserved_quantity` int NOT NULL DEFAULT '0' COMMENT '已核准、尚未完成的交織預留的數量；可申請數量 = quantity - reserved_quantity',
  `created_at` datetime DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `post_id` (`post_id`),
  CONSTRAINT `items_ibfk_1` FOREIGN KEY (`post_id`) REFERENCES `posts` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `locations` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `place_id` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT 'Google 提供的唯一識別碼',
  `name` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '地點/地標名稱 (name)',
  `full_address` text COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '完整地址字串 (formatted_address)',
  `province` varchar(50) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '縣市 (administrative_area_level_1)',
  `city` varchar(50) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '鄉鎮市區 (sublocality_level_1 或 level_2)',
  `route` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '街道名稱 (route)',
  `zip_code` varchar(10) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '郵遞區號 (postal_code)',
  `lat` decimal(10,8) NOT NULL COMMENT '緯度',
  `lng` decimal(11,8) NOT NULL COMMENT '經度',
  `url` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci COMMENT 'Google Maps 連結 (url)',
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `place_id` (`place_id`),
  KEY `idx_province_city` (`province`,`city`),
  KEY `idx_coordinates` (`lat`,`lng`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `members` (
  `user_id` int NOT NULL,
  `member_bio` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
  `member_bio_updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `user_role` varchar(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `location` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `member_name` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `email` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `websites` json DEFAULT NULL,
  `avatar_url` varchar(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `avatar_key` varchar(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `title` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `sort_order` int NOT NULL DEFAULT '0',
  PRIMARY KEY (`user_id`),
  KEY `idx_user_id` (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `message_attachments` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `message_id` bigint unsigned NOT NULL,
  `file_url` varchar(500) COLLATE utf8mb4_unicode_ci NOT NULL,
  `file_type` enum('image','video','file') COLLATE utf8mb4_unicode_ci NOT NULL,
  `created_at` datetime DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `message_id` (`message_id`),
  CONSTRAINT `message_attachments_ibfk_1` FOREIGN KEY (`message_id`) REFERENCES `messages` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `messages` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `conversation_id` bigint unsigned NOT NULL,
  `sender_id` bigint unsigned NOT NULL,
  `content` text CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NOT NULL,
  `message_type` varchar(50) NOT NULL DEFAULT 'text',
  `metadata` json DEFAULT NULL,
  `created_at` datetime DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_conversation_created` (`conversation_id`,`created_at`),
  KEY `fk_msg_sender` (`sender_id`),
  KEY `idx_conversation_id_id` (`conversation_id`,`id` DESC),
  CONSTRAINT `fk_msg_conversation` FOREIGN KEY (`conversation_id`) REFERENCES `conversations` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_msg_sender` FOREIGN KEY (`sender_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `notifications` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `recipient_id` int NOT NULL,
  `sender_id` int DEFAULT NULL,
  `type` varchar(50) NOT NULL,
  `title` varchar(255) NOT NULL,
  `content` text NOT NULL,
  `params` json DEFAULT NULL,
  `link` varchar(255) DEFAULT NULL,
  `is_read` tinyint(1) DEFAULT '0',
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `recipient_id` (`recipient_id`),
  KEY `is_read` (`is_read`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `org_handover_events` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `org_id` bigint unsigned NOT NULL,
  `org_unit_id` bigint unsigned NOT NULL,
  `post_id` bigint unsigned NOT NULL,
  `weave_id` bigint unsigned DEFAULT NULL COMMENT 'NULL = 物品的經手人移轉；有值 = 這筆進行中 Weave 的 Giver 移轉',
  `from_user_id` bigint unsigned NOT NULL COMMENT '原經手人',
  `to_user_id` bigint unsigned NOT NULL COMMENT '新經手人（同單位窗口）',
  `operator_user_id` bigint unsigned NOT NULL COMMENT '執行交接的 Org Admin（或 Platform Admin）',
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_org_handover_events_post` (`post_id`,`created_at`),
  KEY `idx_org_handover_events_weave` (`weave_id`),
  KEY `fk_org_handover_events_unit` (`org_id`,`org_unit_id`),
  KEY `fk_org_handover_events_from` (`from_user_id`),
  KEY `fk_org_handover_events_to` (`to_user_id`),
  KEY `fk_org_handover_events_operator` (`operator_user_id`),
  CONSTRAINT `fk_org_handover_events_unit` FOREIGN KEY (`org_id`, `org_unit_id`) REFERENCES `org_units` (`org_id`, `id`),
  CONSTRAINT `fk_org_handover_events_post` FOREIGN KEY (`post_id`) REFERENCES `posts` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_org_handover_events_weave` FOREIGN KEY (`weave_id`) REFERENCES `weaves` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_org_handover_events_from` FOREIGN KEY (`from_user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_org_handover_events_to` FOREIGN KEY (`to_user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_org_handover_events_operator` FOREIGN KEY (`operator_user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `org_memberships` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `org_id` bigint unsigned NOT NULL,
  `user_id` bigint unsigned NOT NULL,
  `access_level` enum('internal','member') COLLATE utf8mb4_unicode_ci NOT NULL,
  `org_role` enum('admin','member') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'member',
  `org_email` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `verified_at` timestamp NULL DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_org_memberships_org_user` (`org_id`,`user_id`),
  UNIQUE KEY `uq_org_memberships_org_id_id` (`org_id`,`id`),
  KEY `idx_org_memberships_user_id` (`user_id`),
  CONSTRAINT `fk_org_memberships_org` FOREIGN KEY (`org_id`) REFERENCES `organizations` (`id`),
  CONSTRAINT `fk_org_memberships_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `org_post_details` (
  `post_id` bigint unsigned NOT NULL,
  `org_category` varchar(32) COLLATE utf8mb4_unicode_ci NOT NULL,
  `quantity` int unsigned NOT NULL,
  `unit_weight_kg` decimal(10,3) NOT NULL,
  `weight_is_default` tinyint(1) NOT NULL DEFAULT '0',
  `asset_number` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `estimated_value_twd` int unsigned DEFAULT NULL,
  `auto_release_override` enum('auto','manual') COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `auto_release_days` smallint unsigned DEFAULT NULL,
  `pending_public_due_at` datetime(3) DEFAULT NULL,
  `pending_public_by` bigint unsigned DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`post_id`),
  KEY `idx_org_post_details_category` (`org_category`),
  KEY `idx_org_post_details_pending_public` (`pending_public_due_at`),
  CONSTRAINT `fk_org_post_details_pending_public_by` FOREIGN KEY (`pending_public_by`) REFERENCES `users` (`id`),
  CONSTRAINT `fk_org_post_details_post` FOREIGN KEY (`post_id`) REFERENCES `posts` (`id`) ON DELETE CASCADE,
  CONSTRAINT `org_post_details_chk_auto_release` CHECK (((`auto_release_days` is not null) = (`auto_release_override` <=> 'auto'))),
  CONSTRAINT `org_post_details_chk_pending_public` CHECK (((`pending_public_due_at` is null) = (`pending_public_by` is null))),
  CONSTRAINT `org_post_details_chk_auto_release_days` CHECK (((`auto_release_days` is null) or (`auto_release_days` between 1 and 365))),
  CONSTRAINT `org_post_details_chk_quantity` CHECK ((`quantity` >= 1)),
  CONSTRAINT `org_post_details_chk_weight` CHECK ((`unit_weight_kg` > 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `org_pending_public_events` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `post_id` bigint unsigned NOT NULL,
  `org_id` bigint unsigned NOT NULL,
  `action` enum('started','cancelled','skipped','blocked') COLLATE utf8mb4_unicode_ci NOT NULL,
  `asset_disposal_confirmed` tinyint(1) NOT NULL DEFAULT '0',
  `actor_user_id` bigint unsigned NOT NULL,
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `idx_org_pending_public_events_post` (`post_id`,`created_at`),
  KEY `idx_org_pending_public_events_org` (`org_id`,`created_at`),
  KEY `idx_org_pending_public_events_actor` (`actor_user_id`),
  CONSTRAINT `fk_org_pending_public_events_post` FOREIGN KEY (`post_id`) REFERENCES `posts` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_org_pending_public_events_org` FOREIGN KEY (`org_id`) REFERENCES `organizations` (`id`),
  CONSTRAINT `fk_org_pending_public_events_actor` FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `org_post_tier_events` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `post_id` bigint unsigned NOT NULL,
  `org_id` bigint unsigned NOT NULL,
  `from_tier` enum('internal','members','public') COLLATE utf8mb4_unicode_ci NOT NULL,
  `to_tier` enum('internal','members','public') COLLATE utf8mb4_unicode_ci NOT NULL,
  `actor_type` enum('user','system') COLLATE utf8mb4_unicode_ci NOT NULL,
  `actor_user_id` bigint unsigned DEFAULT NULL COMMENT '操作者；系統操作（自動升級）為 NULL',
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `idx_org_post_tier_events_post` (`post_id`,`created_at`),
  KEY `idx_org_post_tier_events_org` (`org_id`,`created_at`),
  KEY `idx_org_post_tier_events_actor` (`actor_user_id`),
  CONSTRAINT `fk_org_post_tier_events_post` FOREIGN KEY (`post_id`) REFERENCES `posts` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_org_post_tier_events_org` FOREIGN KEY (`org_id`) REFERENCES `organizations` (`id`),
  CONSTRAINT `fk_org_post_tier_events_actor` FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`),
  CONSTRAINT `org_post_tier_events_chk_actor` CHECK (((`actor_type` = 'system') = (`actor_user_id` is null))),
  CONSTRAINT `org_post_tier_events_chk_change` CHECK ((`from_tier` <> `to_tier`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `org_unit_contacts` (
  `org_id` bigint unsigned NOT NULL,
  `org_unit_id` bigint unsigned NOT NULL,
  `membership_id` bigint unsigned NOT NULL,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`org_unit_id`,`membership_id`),
  KEY `idx_org_unit_contacts_membership` (`org_id`,`membership_id`),
  CONSTRAINT `fk_org_unit_contacts_unit` FOREIGN KEY (`org_id`,`org_unit_id`) REFERENCES `org_units` (`org_id`,`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_org_unit_contacts_membership` FOREIGN KEY (`org_id`,`membership_id`) REFERENCES `org_memberships` (`org_id`,`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `org_units` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `org_id` bigint unsigned NOT NULL,
  `name` varchar(100) COLLATE utf8mb4_unicode_ci NOT NULL,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_org_units_org_id_id` (`org_id`,`id`),
  UNIQUE KEY `uq_org_units_org_id_name` (`org_id`,`name`),
  CONSTRAINT `fk_org_units_org` FOREIGN KEY (`org_id`) REFERENCES `organizations` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `org_weave_events` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `weave_id` bigint unsigned NOT NULL,
  `post_id` bigint unsigned NOT NULL,
  `org_id` bigint unsigned NOT NULL,
  `action` enum('approved','declined','withdrawn','cancelled','confirmed','completed') COLLATE utf8mb4_unicode_ci NOT NULL,
  `actor_user_id` bigint unsigned DEFAULT NULL COMMENT '操作者；系統自動婉拒為 NULL',
  `created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `idx_org_weave_events_post` (`post_id`,`created_at`),
  KEY `idx_org_weave_events_org` (`org_id`,`created_at`),
  KEY `idx_org_weave_events_weave` (`weave_id`),
  KEY `idx_org_weave_events_actor` (`actor_user_id`),
  CONSTRAINT `fk_org_weave_events_weave` FOREIGN KEY (`weave_id`) REFERENCES `weaves` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_org_weave_events_post` FOREIGN KEY (`post_id`) REFERENCES `posts` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_org_weave_events_org` FOREIGN KEY (`org_id`) REFERENCES `organizations` (`id`),
  CONSTRAINT `fk_org_weave_events_actor` FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `organizations` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `public_id` char(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `name` varchar(100) COLLATE utf8mb4_unicode_ci NOT NULL,
  `publisher_display` enum('org','org_unit','anonymous') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'org',
  `is_demo` tinyint(1) NOT NULL DEFAULT '0',
  `auto_release_enabled` tinyint(1) NOT NULL DEFAULT '1',
  `auto_release_days` smallint unsigned NOT NULL DEFAULT '30',
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_organizations_public_id` (`public_id`),
  CONSTRAINT `organizations_chk_auto_release_days` CHECK ((`auto_release_days` >= 1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `payment_refunds` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '退款記錄主鍵 ID',
  `payment_id` int NOT NULL COMMENT '關聯之原付款紀錄 ID (payments.id)',
  `merchant_refund_no` varchar(50) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '商店自訂退款單號',
  `refund_amount` int NOT NULL COMMENT '退款金額 (新台幣整數)',
  `reason` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '退款原因說明',
  `status` enum('PENDING','SUCCESS','FAILED') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'PENDING' COMMENT '退款狀態 (PENDING 處理中, SUCCESS 成功, FAILED 失敗)',
  `provider_refund_id` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '金流商退款流水號/交易代碼',
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP COMMENT '建立時間',
  `updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新時間',
  PRIMARY KEY (`id`),
  UNIQUE KEY `merchant_refund_no` (`merchant_refund_no`),
  KEY `idx_payment_id` (`payment_id`),
  CONSTRAINT `payment_refunds_ibfk_1` FOREIGN KEY (`payment_id`) REFERENCES `payments` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='退款紀錄表';
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `payments` (
  `id` int NOT NULL AUTO_INCREMENT COMMENT '主鍵 ID',
  `user_id` int NOT NULL COMMENT '建立付款的使用者 ID',
  `merchant_trade_no` varchar(20) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT '商店自訂訂單編號 (綠界 MerchantTradeNo)',
  `provider` varchar(20) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'ECPAY' COMMENT '金流服務商 (如 ECPAY)',
  `payment_method` varchar(20) COLLATE utf8mb4_unicode_ci DEFAULT 'Credit' COMMENT '付款方式 (如 Credit, ATM, CVS)',
  `amount` int NOT NULL COMMENT '交易金額 (新台幣整數)',
  `currency` char(3) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'TWD' COMMENT '幣別 (預設 TWD)',
  `status` enum('PENDING','PAID','FAILED','CANCELLED','PARTIAL_REFUNDED','REFUNDED') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'PENDING' COMMENT '付款狀態 (PENDING 待付款, PAID 已付款, FAILED 失敗, CANCELLED 已取消, PARTIAL_REFUNDED 部分退款, REFUNDED 已全額退款)',
  `trade_no` varchar(50) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '金流商交易編號 (綠界 TradeNo)',
  `rtn_code` int DEFAULT NULL COMMENT '金流商回傳代碼 (綠界 RtnCode，1 代表成功)',
  `rtn_msg` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT '金流商回傳訊息 (綠界 RtnMsg)',
  `payment_date` datetime DEFAULT NULL COMMENT '付款完成時間 (綠界 PaymentDate)',
  `simulated_paid` tinyint(1) NOT NULL DEFAULT '0' COMMENT '是否為模擬付款 (0: 否, 1: 是)',
  `processed_at` datetime DEFAULT NULL COMMENT '系統處理 Webhook 回呼完成時間',
  `raw_callback_payload` json DEFAULT NULL COMMENT '金流商回傳之原始 Webhook Payload (JSON)',
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP COMMENT '建立時間',
  `updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新時間',
  PRIMARY KEY (`id`),
  UNIQUE KEY `merchant_trade_no` (`merchant_trade_no`),
  UNIQUE KEY `trade_no` (`trade_no`),
  KEY `idx_user_status` (`user_id`,`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='金流交易表';
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `post_likes` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `post_id` bigint unsigned NOT NULL,
  `created_at` datetime DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `unique_user_post` (`user_id`,`post_id`),
  KEY `idx_post` (`post_id`),
  KEY `idx_user` (`user_id`),
  CONSTRAINT `post_likes_ibfk_1` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `post_likes_ibfk_2` FOREIGN KEY (`post_id`) REFERENCES `posts` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `post_sources` (
  `post_id` bigint unsigned NOT NULL COMMENT '對應的 Mirrored Post',
  `source_platform` enum('facebook_group') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'facebook_group',
  `source_id` varchar(32) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT 'Source Post 在來源平台的 ID',
  `source_url` varchar(500) COLLATE utf8mb4_unicode_ci NOT NULL,
  `source_author` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT 'Source Post 的作者名稱；NULL = 未擷取',
  `last_checked_at` datetime DEFAULT NULL COMMENT '最後一次回查 Source Post 的時間；NULL = 轉載後尚未回查',
  `closed_at` datetime DEFAULT NULL COMMENT 'Source Closed 的時間；NULL = 來源仍開放',
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '轉載時間',
  PRIMARY KEY (`post_id`),
  UNIQUE KEY `uq_post_sources_source` (`source_platform`,`source_id`),
  KEY `idx_post_sources_recheck` (`closed_at`,`last_checked_at`),
  KEY `idx_post_sources_created_at` (`created_at`),
  CONSTRAINT `fk_post_sources_post` FOREIGN KEY (`post_id`) REFERENCES `posts` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `post_views` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `post_id` bigint unsigned NOT NULL,
  `viewed_at` timestamp NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_user_post` (`user_id`,`post_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `posts` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `public_id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `user_id` bigint unsigned NOT NULL,
  `org_id` bigint unsigned DEFAULT NULL,
  `org_unit_id` bigint unsigned DEFAULT NULL,
  `audience_tier` enum('internal','members','public') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'public',
  `title` varchar(200) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `content` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `location_id` bigint unsigned DEFAULT NULL,
  `type` enum('wish','share','commons') COLLATE utf8mb4_unicode_ci NOT NULL,
  `status` enum('active','inactive') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT 'active',
  `tags` varchar(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `category_id` int NOT NULL,
  `condition_level` tinyint NOT NULL,
  `expires_at` timestamp NULL DEFAULT NULL,
  `view_count` int DEFAULT '0',
  `likes_count` int DEFAULT '0',
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `deleted_at` timestamp NULL DEFAULT NULL,
  `comment_count` bigint NOT NULL DEFAULT '0',
  `hot_score` double NOT NULL DEFAULT '0',
  `embedding` json DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_posts_public_id` (`public_id`),
  KEY `idx_user_id` (`user_id`),
  KEY `idx_type` (`type`),
  KEY `idx_status` (`status`),
  KEY `idx_category_id` (`category_id`),
  KEY `idx_created_at` (`created_at`),
  KEY `idx_expires_at` (`expires_at`),
  KEY `idx_condition_level` (`condition_level`),
  KEY `idx_type_status` (`type`,`status`),
  KEY `idx_type_category` (`type`,`category_id`),
  KEY `fk_post_location` (`location_id`),
  KEY `idx_deleted_at` (`deleted_at`),
  KEY `idx_hot_score` (`hot_score` DESC),
  KEY `idx_posts_org_tier` (`org_id`,`audience_tier`),
  KEY `idx_posts_audience_tier` (`audience_tier`),
  KEY `fk_posts_org_unit` (`org_id`,`org_unit_id`),
  FULLTEXT KEY `idx_search` (`title`,`content`,`tags`) /*!50100 WITH PARSER `ngram` */ ,
  CONSTRAINT `fk_post_location` FOREIGN KEY (`location_id`) REFERENCES `locations` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_posts_condition_level` FOREIGN KEY (`condition_level`) REFERENCES `conditions` (`level`),
  CONSTRAINT `fk_posts_org` FOREIGN KEY (`org_id`) REFERENCES `organizations` (`id`),
  CONSTRAINT `fk_posts_org_unit` FOREIGN KEY (`org_id`, `org_unit_id`) REFERENCES `org_units` (`org_id`, `id`),
  CONSTRAINT `fk_posts_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `posts_ibfk_1` FOREIGN KEY (`category_id`) REFERENCES `categories` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `posts_chk_1` CHECK (((`condition_level` >= 1) and (`condition_level` <= 5))),
  CONSTRAINT `posts_chk_org_unit` CHECK (((`org_id` IS NULL) = (`org_unit_id` IS NULL))),
  CONSTRAINT `posts_chk_personal_public` CHECK (((`org_id` IS NOT NULL) OR (`audience_tier` = 'public')))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `push_devices` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `endpoint` varchar(1024) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Push service URL of the subscription',
  `p256dh` varchar(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Subscription public key (base64url)',
  `auth` varchar(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL COMMENT 'Subscription auth secret (base64url)',
  `user_agent` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `last_used_at` datetime DEFAULT NULL COMMENT 'Last push the push service accepted',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_push_devices_endpoint` (`endpoint`),
  KEY `idx_push_devices_user` (`user_id`),
  CONSTRAINT `fk_push_devices_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `push_preferences` (
  `user_id` bigint unsigned NOT NULL,
  `messages` tinyint(1) NOT NULL DEFAULT '1',
  `weaves` tinyint(1) NOT NULL DEFAULT '1',
  `comments` tinyint(1) NOT NULL DEFAULT '1',
  `likes` tinyint(1) NOT NULL DEFAULT '0',
  `orders` tinyint(1) NOT NULL DEFAULT '1' COMMENT 'Delivery & orders',
  `organisation` tinyint(1) NOT NULL DEFAULT '1',
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`user_id`),
  CONSTRAINT `fk_push_preferences_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `user_profiles` (
  `user_id` int NOT NULL,
  `bio` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci,
  `bio_updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `custom_name` varchar(30) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `contact_email` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `contact_phone` varchar(20) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `interest_vector` json DEFAULT NULL,
  `vector_updated_at` timestamp NULL DEFAULT NULL,
  PRIMARY KEY (`user_id`),
  KEY `idx_user_id` (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `user_stats` (
  `user_id` bigint unsigned NOT NULL,
  `post_count` int DEFAULT '0' COMMENT 'Number of posts published',
  `item_count` int DEFAULT '0' COMMENT 'Number of distinct items published',
  `total_item_quantity` int DEFAULT '0' COMMENT 'Total quantity of all items',
  `posts_with_items` int DEFAULT '0' COMMENT 'Number of posts that have items',
  `weave_count` int DEFAULT '0' COMMENT 'Total number of completed transactions',
  `weave_as_giver` int DEFAULT '0' COMMENT 'Number of times as giver',
  `weave_as_receiver` int DEFAULT '0' COMMENT 'Number of times as receiver',
  `total_quantity_given` int DEFAULT '0' COMMENT 'Total quantity of items given away',
  `total_quantity_received` int DEFAULT '0' COMMENT 'Total quantity of items received',
  `total_likes` int DEFAULT '0' COMMENT 'Total likes received',
  `total_comments` int DEFAULT '0' COMMENT 'Total comments received',
  `total_views` int DEFAULT '0' COMMENT 'Total views received',
  `points` decimal(10,2) DEFAULT '0.00' COMMENT 'User points',
  `give_success_rate` decimal(5,2) DEFAULT '0.00' COMMENT 'Give success rate (%)',
  `last_calculated_at` timestamp NULL DEFAULT NULL COMMENT 'Last calculation time',
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`user_id`),
  KEY `idx_points` (`points` DESC),
  KEY `idx_weave_count` (`weave_count` DESC),
  KEY `idx_total_quantity_given` (`total_quantity_given` DESC),
  KEY `idx_total_quantity_received` (`total_quantity_received` DESC),
  KEY `idx_give_success_rate` (`give_success_rate` DESC),
  CONSTRAINT `fk_user_stats_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='User statistics cache table';
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `users` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `username` varchar(255) NOT NULL,
  `password` varchar(255) DEFAULT NULL,
  `email` varchar(255) NOT NULL,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `role` varchar(255) NOT NULL DEFAULT 'user',
  `salt` char(32) DEFAULT NULL,
  `google_id` varchar(255) DEFAULT NULL,
  `facebook_id` varchar(255) DEFAULT NULL,
  `providers` json DEFAULT NULL,
  `avatar_url` varchar(500) DEFAULT NULL,
  `avatar_key` varchar(500) DEFAULT NULL,
  `contact_line` varchar(255) DEFAULT NULL,
  `public_id` char(36) NOT NULL,
  `locale` enum('zh-TW','en') NOT NULL DEFAULT 'zh-TW',
  `email_verified_at` datetime(3) DEFAULT NULL COMMENT '點了驗證信連結的時間；NULL 不代表未證明，連結過 Google／Facebook 也算（emailOwnership.ts）',
  `must_verify_email` tinyint(1) NOT NULL DEFAULT '0' COMMENT '1 = 證明信箱前不能貼文、留言、按讚、傳訊息、交織；加入此規則前就有的帳號為 0（ADR 0017）',
  PRIMARY KEY (`id`),
  UNIQUE KEY `email` (`email`),
  UNIQUE KEY `idx_public_id` (`public_id`),
  UNIQUE KEY `google_id` (`google_id`),
  UNIQUE KEY `facebook_id` (`facebook_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `weave_items` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `weave_id` bigint unsigned NOT NULL COMMENT '對應的 weave 紀錄',
  `item_id` bigint unsigned DEFAULT NULL COMMENT '對應的 item，若 item 被刪除可為 NULL',
  `quantity` int NOT NULL DEFAULT '1' COMMENT '該項目的數量',
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_weave_id` (`weave_id`),
  KEY `idx_item_id` (`item_id`),
  CONSTRAINT `fk_weave_items_item` FOREIGN KEY (`item_id`) REFERENCES `items` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_weave_items_weave` FOREIGN KEY (`weave_id`) REFERENCES `weaves` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE `weaves` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `post_id` bigint unsigned NOT NULL COMMENT '哪篇貼文',
  `giver_id` bigint unsigned NOT NULL COMMENT '給予者（交出物品的一方；Share 為 Post Author，Wish 為 Initiator，見 ADR 0001）',
  `receiver_id` bigint unsigned NOT NULL COMMENT '接收者（收到物品的一方；Share 為 Initiator，Wish 為 Post Author，見 ADR 0001）',
  `receiver_org_unit_id` bigint unsigned DEFAULT NULL COMMENT '物品流向的單位（申請人送出時選擇；個人 Weave 為 NULL，見 ADR 0004）',
  `conversation_id` bigint unsigned DEFAULT NULL,
  `status` enum('approved','completed','cancelled','requested','declined','withdrawn') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT 'requested',
  `giver_confirmed` tinyint(1) DEFAULT '0',
  `receiver_confirmed` tinyint(1) DEFAULT '0',
  `notes` text COLLATE utf8mb4_unicode_ci COMMENT '備註',
  `completed_at` timestamp NULL DEFAULT NULL COMMENT '完成時間',
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_post_id` (`post_id`),
  KEY `idx_giver_id` (`giver_id`),
  KEY `idx_receiver_id` (`receiver_id`),
  KEY `idx_status` (`status`),
  KEY `idx_completed_at` (`completed_at`),
  KEY `idx_conversation_id` (`conversation_id`),
  KEY `idx_weaves_receiver_org_unit` (`receiver_org_unit_id`),
  CONSTRAINT `fk_weaves_conversation` FOREIGN KEY (`conversation_id`) REFERENCES `conversations` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_weaves_giver` FOREIGN KEY (`giver_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_weaves_post` FOREIGN KEY (`post_id`) REFERENCES `posts` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_weaves_receiver` FOREIGN KEY (`receiver_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_weaves_receiver_org_unit` FOREIGN KEY (`receiver_org_unit_id`) REFERENCES `org_units` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40103 SET TIME_ZONE=@OLD_TIME_ZONE */;

/*!40101 SET SQL_MODE=@OLD_SQL_MODE */;
/*!40014 SET FOREIGN_KEY_CHECKS=@OLD_FOREIGN_KEY_CHECKS */;
/*!40014 SET UNIQUE_CHECKS=@OLD_UNIQUE_CHECKS */;
/*!40101 SET CHARACTER_SET_CLIENT=@OLD_CHARACTER_SET_CLIENT */;
/*!40101 SET CHARACTER_SET_RESULTS=@OLD_CHARACTER_SET_RESULTS */;
/*!40101 SET COLLATION_CONNECTION=@OLD_COLLATION_CONNECTION */;
/*!40111 SET SQL_NOTES=@OLD_SQL_NOTES */;

