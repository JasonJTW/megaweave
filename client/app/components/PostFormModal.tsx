"use client";

import React, { useState, useEffect, useId, useRef } from "react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { enUS, zhTW, type Locale as DateFnsLocale } from "date-fns/locale";
import type { Locale } from "@/i18n/routing";
import { APP_TIME_ZONE, isBeforeToday } from "@/i18n/timeZone";
import { X, Calendar as CalendarIcon } from "lucide-react";
import { useCategoryName, useConditionText } from "@/i18n/referenceNames";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Calendar } from "@/components/ui/calendar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectTrigger,
  SelectContent,
  SelectItem,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { usePost } from "../contexts/PostContext";
import type { ItemInput, Post } from "../types/schema";
import {
  checkDraft,
  draftOf,
  photoCount,
  POST_LIMITS,
  type DraftProblem,
  type PostDraft,
} from "@/lib/postDraft";
import { pickedLocationFrom } from "@/lib/publicListing";
import { getImageUrl } from "@/utils/imageUtils";
import {
  parseGooglePlace,
  GOOGLE_AUTOCOMPLETE_FIELDS,
} from "@/utils/locationUtils";
import AddIcon from "./icons/AddIcon";
import DeleteIcon from "./icons/DeleteIcon";
import TagIcon from "./icons/TagIcon";
import LocationIcon from "./icons/LocationIcon";
import ClockIcon from "./icons/ClockIcon";
import toast from "react-hot-toast";

/** react-day-picker localises month and weekday names from a date-fns locale. */
const CALENDAR_LOCALES: Record<Locale, DateFnsLocale> = {
  "zh-TW": zhTW,
  en: enUS,
};

interface PostFormModalProps {
  /** The type of a new post. */
  type: Post["type"];
  /** The post to edit; left out for a new one. */
  post?: Post;
  isSubmitting: boolean;
  onClose: () => void;
  /** Gets a draft that passed the form's checks. */
  onSubmit: (draft: PostDraft) => Promise<void>;
}

const HEADING = {
  share: "titleShare",
  wish: "titleWish",
  commons: "titleCommons",
} as const;

/** What each problem's message needs besides its key in `PostForm`. */
const PROBLEM_VALUES: Partial<Record<DraftProblem, Record<string, number>>> = {
  tooManyItems: { max: POST_LIMITS.items },
  titleLength: POST_LIMITS.title,
  contentLength: POST_LIMITS.content,
};

/** Writes a new post or edits one. Mounting it opens it, with a fresh draft. */
export default function PostFormModal({
  type,
  post,
  isSubmitting,
  onClose,
  onSubmit,
}: PostFormModalProps) {
  const titleId = useId();
  const t = useTranslations("PostForm");
  const formatter = useFormatter();
  const locale = useLocale();
  const { categories, conditions } = usePost();
  const categoryName = useCategoryName();
  const conditionText = useConditionText();
  const locationInputRef = useRef<HTMLInputElement | null>(null);

  const [draft, setDraft] = useState(() => draftOf(post));
  const edit = (change: Partial<PostDraft>) =>
    setDraft((prev) => ({ ...prev, ...change }));
  const editItem = (index: number, change: Partial<ItemInput>) =>
    setDraft((prev) => ({
      ...prev,
      items: prev.items.map((item, i) =>
        i === index ? { ...item, ...change } : item,
      ),
    }));
  const [tagInput, setTagInput] = useState("");
  // Fields are marked once the user has tried to send, and unmarked as they are fixed
  const [tried, setTried] = useState(false);
  const check = checkDraft(draft, post);
  const invalid = tried ? check : undefined;

  const existingImages = post?.images ?? [];
  const isFullOfPhotos = photoCount(draft, post) >= POST_LIMITS.images;
  const { newImages } = draft;
  const [previewUrls, setPreviewUrls] = useState<string[]>([]);

  // Manage preview URLs lifecycle to avoid calling URL.createObjectURL on re-renders
  useEffect(() => {
    const urls = newImages.map((file) => URL.createObjectURL(file));
    setPreviewUrls(urls);
    return () => {
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [newImages]);

  //* Google 地點建議：script 由 layout 非同步載入，載好前每 500ms 再試
  useEffect(() => {
    let autocomplete: google.maps.places.Autocomplete | null = null;
    const attach = () => {
      if (!window.google?.maps?.places || !locationInputRef.current) {
        return false;
      }
      autocomplete = new google.maps.places.Autocomplete(
        locationInputRef.current,
        {
          componentRestrictions: { country: "tw" },
          fields: GOOGLE_AUTOCOMPLETE_FIELDS,
        },
      );
      autocomplete.addListener("place_changed", () => {
        const location = pickedLocationFrom(
          parseGooglePlace(autocomplete?.getPlace()),
        );
        if (!location) return;
        setDraft((prev) => ({
          ...prev,
          location,
          locationText: location.full_address,
        }));
      });
      return true;
    };
    let timer: number | undefined;
    if (!attach()) {
      timer = window.setInterval(() => {
        if (attach()) window.clearInterval(timer);
      }, 500);
    }
    return () => {
      window.clearInterval(timer);
      if (autocomplete) google.maps.event.clearInstanceListeners(autocomplete);
    };
  }, []);

  const invalidFieldBorderClass = (hasError?: boolean) =>
    hasError ? "border-red-500" : "";

  const invalidInputOnlyClass = (hasError?: boolean) =>
    hasError ? "[&_input]:!border-red-500" : "";

  const handleImageSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (photoCount(draft, post) + files.length > POST_LIMITS.images) {
      toast.error(t("imageLimitExceeded", { max: POST_LIMITS.images }));
      return;
    }

    const validFiles = files.filter((file) => {
      if (file.size > POST_LIMITS.imageMegabytes * 1024 * 1024) {
        toast.error(
          t("fileTooLarge", {
            filename: file.name,
            limit: POST_LIMITS.imageMegabytes,
          }),
        );
        return false;
      }
      if (!file.type.startsWith("image/")) {
        toast.error(t("invalidFileType", { filename: file.name }));
        return false;
      }
      return true;
    });

    edit({ newImages: [...draft.newImages, ...validFiles] });
  };

  const removeSelectedImage = (index: number) =>
    edit({ newImages: draft.newImages.filter((_, i) => i !== index) });

  const toggleExistingImageDeletion = (id: number) =>
    edit({
      deletedImageIds: draft.deletedImageIds.includes(id)
        ? draft.deletedImageIds.filter((deleted) => deleted !== id)
        : [...draft.deletedImageIds, id],
    });

  // --- Tag chip handlers ---
  /** The tags with the one still being typed. */
  const tagsWithInput = () => {
    const value = tagInput.trim().replace(/^#/, "");
    return value && !draft.tags.includes(value)
      ? [...draft.tags, value]
      : draft.tags;
  };

  const commitTagInput = () => {
    edit({ tags: tagsWithInput() });
    setTagInput("");
  };

  const handleTagKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // Ignore Space/Enter while IME is composing (e.g. Zhuyin / Pinyin)
    if (e.nativeEvent.isComposing) return;
    if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      commitTagInput();
    } else if (e.key === "Backspace" && tagInput === "") {
      // Remove last tag on backspace when input is empty
      edit({ tags: draft.tags.slice(0, -1) });
    }
  };

  const removeTag = (index: number) =>
    edit({ tags: draft.tags.filter((_, i) => i !== index) });
  // --- End tag chip handlers ---

  const handleSubmitClick = () => {
    setTried(true);
    if (check.problem) {
      toast.error(t(check.problem, PROBLEM_VALUES[check.problem]));
      return;
    }
    void onSubmit({ ...draft, tags: tagsWithInput() });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="pointer-events-auto fixed inset-0 z-50 flex justify-center overflow-y-auto bg-primary-5 font-ddin"
    >
      <div className="min-h-screen w-full max-w-2xl rounded-lg bg-primary-5 md:max-w-5xl">
        <div className="px-7 py-6">
          <div className="relative flex items-center justify-center border-b pb-2">
            <h2
              id={titleId}
              className="text-2xl font-bold capitalize text-gray-900"
            >
              {t(post ? "titleEdit" : HEADING[type])}
            </h2>
            <button
              onClick={onClose}
              aria-label={t("close")}
              className="absolute -right-2 -top-1 text-gray-400 hover:text-gray-600"
            >
              <DeleteIcon />
            </button>
          </div>

          <div className="mt-4 flex flex-col gap-4 md:flex-row md:items-start md:gap-6">
            {/* 圖片上傳區域 */}
            <div className="w-full md:w-1/2 md:shrink-0">
              <div className="">
                <input
                  type="file"
                  multiple
                  accept="image/*"
                  onChange={handleImageSelect}
                  className="hidden"
                  id="image-upload"
                  disabled={isFullOfPhotos}
                />
              </div>

              {/* 圖片預覽區域 (既存圖片與新圖片) */}
              <div className="grid grid-cols-5 gap-2">
                {/* 既存圖片 */}
                {existingImages.map((img, index) => {
                  const isDeleted = draft.deletedImageIds.includes(img.id);
                  return (
                    <div key={`existing-${img.id}`} className="group relative">
                      <div
                        className={`aspect-square overflow-hidden rounded-lg bg-gray-100 ${
                          isDeleted ? "border-2 border-red-500 opacity-30" : ""
                        }`}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={
                            img.s3_key ? getImageUrl(img.s3_key, "medium") : ""
                          }
                          alt={t("existingImageAlt", { index: index + 1 })}
                          className="h-full w-full object-cover"
                        />
                      </div>
                      {!isDeleted ? (
                        <button
                          type="button"
                          onClick={() => toggleExistingImageDeletion(img.id)}
                          aria-label={t("removeImage")}
                          className="absolute -right-1 -top-1 rounded-full bg-red-600 p-0.5 text-white opacity-0 transition-opacity group-hover:opacity-100"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => toggleExistingImageDeletion(img.id)}
                          aria-label={t("restoreImage")}
                          className="absolute -right-1 -top-1 flex items-center justify-center rounded-full bg-green-600 p-0.5 text-[10px] text-white"
                          style={{ width: "16px", height: "16px" }}
                        >
                          +
                        </button>
                      )}
                    </div>
                  );
                })}

                {/* 新選擇的圖片 */}
                {newImages.map((_, index) => (
                  <div key={`new-${index}`} className="group relative">
                    <div className="aspect-square overflow-hidden rounded-lg border-2 border-dashed border-primary bg-gray-100">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={previewUrls[index]}
                        alt={t("newImageAlt", { index: index + 1 })}
                        className="h-full w-full object-cover"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => removeSelectedImage(index)}
                      aria-label={t("removeImage")}
                      className="absolute -right-1 -top-1 rounded-full bg-red-600 p-0.5 text-white opacity-0 transition-opacity group-hover:opacity-100"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>

              {/* 上傳按鈕 */}
              <div
                className={`flex min-h-[150px] items-center justify-center rounded-lg bg-primary-30 p-6 md:min-h-[250px] ${
                  invalid?.fields.images ? "border border-red-500" : ""
                }`}
              >
                <label
                  htmlFor="image-upload"
                  aria-label={t("addImage")}
                  className={`inline-flex cursor-pointer items-center px-4 py-2 transition-all duration-200 ease-in-out hover:scale-125 ${
                    isFullOfPhotos
                      ? "pointer-events-none cursor-not-allowed opacity-50"
                      : ""
                  }`}
                >
                  <AddIcon className="text-white" />
                </label>
              </div>
            </div>

            {/* 表單欄位區域 */}
            <div className="w-full space-y-[10px] md:w-1/2">
              {/* Category */}
              <div>
                <Select
                  value={draft.categoryId?.toString()}
                  onValueChange={(value) =>
                    edit({ categoryId: parseInt(value) })
                  }
                  required
                >
                  <SelectTrigger
                    className={`w-full bg-white ${invalidFieldBorderClass(
                      invalid?.fields.categoryId,
                    )}`}
                  >
                    <SelectValue placeholder={t("categoryPlaceholder")} />
                  </SelectTrigger>

                  <SelectContent>
                    {categories.map((cat) => (
                      <SelectItem key={cat.id} value={cat.id.toString()}>
                        {categoryName(cat)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Condition */}
              <div>
                <Select
                  value={
                    draft.conditionLevel !== null
                      ? String(draft.conditionLevel)
                      : undefined
                  }
                  onValueChange={(value) =>
                    edit({ conditionLevel: parseInt(value) })
                  }
                  required
                >
                  <SelectTrigger
                    className={`w-full bg-white ${invalidFieldBorderClass(
                      invalid?.fields.conditionLevel,
                    )}`}
                  >
                    <SelectValue placeholder={t("conditionPlaceholder")}>
                      {draft.conditionLevel !== null &&
                        conditionText.name(
                          draft.conditionLevel,
                          conditions.find(
                            (c) => c.level === draft.conditionLevel,
                          )?.name,
                        )}
                    </SelectValue>
                  </SelectTrigger>

                  <SelectContent>
                    {conditions.map((condition) => (
                      <SelectItem
                        key={condition.id}
                        value={String(condition.level)}
                      >
                        {t("conditionOption", {
                          name: conditionText.name(
                            condition.level,
                            condition.name,
                          ),
                          description: conditionText.description(
                            condition.level,
                            condition.description,
                          ),
                        })}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Title */}
              <div className={invalidInputOnlyClass(invalid?.fields.title)}>
                <Input
                  type="text"
                  required
                  placeholder={t("titlePlaceholder")}
                  maxLength={POST_LIMITS.title.max}
                  value={draft.title}
                  onChange={(e) => edit({ title: e.target.value })}
                />
              </div>

              {/* Hashtag – tag chips */}
              <div className="flex flex-col gap-1">
                <div className="flex items-center gap-[5px]">
                  <TagIcon className="h-[24px] w-[24px] shrink-0 text-primary" />
                  <input
                    type="text"
                    placeholder={t("tagPlaceholder")}
                    value={tagInput}
                    onChange={(e) => setTagInput(e.target.value)}
                    onKeyDown={handleTagKeyDown}
                    onBlur={commitTagInput}
                    className="h-9 w-full rounded-[20px] border border-gray-300 bg-white px-3 py-1 text-[18px] placeholder:text-[18px] placeholder:font-medium placeholder:text-primary-75 focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                </div>
                {draft.tags.length > 0 && (
                  <div className="ml-8 flex flex-wrap gap-1.5 pt-0.5">
                    {draft.tags.map((tag, i) => (
                      <span
                        key={i}
                        className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2.5 py-0.5 text-sm font-medium text-primary"
                      >
                        #{tag}
                        <button
                          type="button"
                          onClick={() => removeTag(i)}
                          className="ml-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full text-primary/60 transition-colors hover:bg-primary/20 hover:text-primary"
                          aria-label={t("removeTag", { tag })}
                        >
                          <X className="h-2.5 w-2.5" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* Location */}
              <div className="flex items-center gap-[5px]">
                <LocationIcon className="h-[24px] w-[24px] text-primary" />
                <div
                  className={`flex-1 ${invalidInputOnlyClass(invalid?.fields.location)}`}
                >
                  <Input
                    ref={locationInputRef}
                    type="text"
                    required
                    placeholder={t("locationPlaceholder")}
                    value={draft.locationText}
                    // Changed text is no longer the place that was picked
                    onChange={(e) =>
                      edit({ locationText: e.target.value, location: null })
                    }
                  />
                </div>
              </div>

              {/* Expiry Date & Public/Hidden Switch */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-[5px]">
                  <ClockIcon className="h-[24px] w-[24px] text-primary" />
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button
                        variant="outline"
                        data-empty={!draft.expiresOn}
                        className={`w-[212px] justify-between bg-white text-left font-medium tracking-normal text-primary-75 ${invalidFieldBorderClass(
                          invalid?.fields.expiresOn,
                        )}`}
                      >
                        {draft.expiresOn ? (
                          formatter.dateTime(draft.expiresOn, {
                            dateStyle: "long",
                          })
                        ) : (
                          <span className="text-[18px] font-medium tracking-normal text-primary-75">
                            {t("expiryDate")}
                          </span>
                        )}
                        <CalendarIcon className="h-4 w-4 opacity-50" />
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-auto p-0" align="start">
                      <Calendar
                        mode="single"
                        timeZone={APP_TIME_ZONE}
                        locale={CALENDAR_LOCALES[locale]}
                        labels={{
                          labelPrevious: () => t("previousMonth"),
                          labelNext: () => t("nextMonth"),
                        }}
                        selected={draft.expiresOn}
                        onSelect={(date) => edit({ expiresOn: date })}
                        defaultMonth={draft.expiresOn}
                        disabled={(date) => isBeforeToday(date)}
                        required
                      />
                    </PopoverContent>
                  </Popover>
                </div>

                {/* Status Switch (Public / Hidden) */}
                <div className="flex items-center gap-2 rounded-xl bg-secondary/50 px-3 py-1.5 font-ddin">
                  <span
                    className={`text-[15px] font-medium transition-colors ${
                      draft.status === "active"
                        ? "font-bold text-megaweave-forest-dark"
                        : "text-gray-400"
                    }`}
                  >
                    {draft.status === "active"
                      ? t("statusPublic")
                      : t("statusHidden")}
                  </span>
                  <Switch
                    checked={draft.status === "active"}
                    onCheckedChange={(checked) =>
                      edit({ status: checked ? "active" : "inactive" })
                    }
                  />
                </div>
              </div>

              {/* Description */}
              <div>
                <textarea
                  required
                  rows={4}
                  maxLength={POST_LIMITS.content.max}
                  placeholder={t("descriptionPlaceholder")}
                  className={`w-full rounded-[20px] border px-3 py-2 placeholder:text-lg placeholder:font-semibold placeholder:text-primary-75 ${
                    invalid?.fields.content
                      ? "border-red-500"
                      : "border-gray-300"
                  }`}
                  value={draft.content}
                  onChange={(e) => edit({ content: e.target.value })}
                />
                <div
                  className={`mt-0.5 pr-2 text-right text-xs ${
                    draft.content.length >= POST_LIMITS.content.max
                      ? "font-bold text-red-500"
                      : "text-gray-400"
                  }`}
                >
                  {t("characterCount", {
                    count: formatter.number(draft.content.length),
                    max: formatter.number(POST_LIMITS.content.max),
                  })}
                </div>
              </div>

              {/* Items */}
              {draft.items.map((item, i) => (
                <div className="flex w-full flex-row gap-2" key={i}>
                  <div
                    className={`!flex-[3] ${invalidInputOnlyClass(invalid?.items[i].title)}`}
                  >
                    <Input
                      type="text"
                      maxLength={POST_LIMITS.itemTitle}
                      placeholder={t("itemPlaceholder")}
                      value={item.title}
                      forceShowClear={true}
                      // The first press empties the name, the next one removes the row
                      onClear={() =>
                        item.title.trim()
                          ? editItem(i, { title: "" })
                          : edit({
                              items: draft.items.filter((_, idx) => idx !== i),
                            })
                      }
                      onChange={(e) => editItem(i, { title: e.target.value })}
                    />
                  </div>
                  <div
                    className={`!flex-[1] ${invalidInputOnlyClass(invalid?.items[i].quantity)}`}
                  >
                    <Input
                      type="number"
                      min={1}
                      className="!flex-[1] text-center text-[18px] placeholder:text-center placeholder:text-[14px]"
                      placeholder={t("quantityPlaceholder")}
                      value={item.quantity}
                      onChange={(e) =>
                        editItem(i, {
                          quantity: e.target.value
                            ? parseInt(e.target.value)
                            : "",
                        })
                      }
                    />
                  </div>
                </div>
              ))}

              <div className="flex items-center justify-between space-x-3">
                <Button
                  type="button"
                  disabled={draft.items.length >= POST_LIMITS.items}
                  aria-label={t("addItem")}
                  onClick={() =>
                    edit({
                      items: [...draft.items, { title: "", quantity: "" }],
                    })
                  }
                  className="border border-primary-30 bg-white py-[8px] text-[18pt] leading-[18px] text-primary shadow-none disabled:cursor-not-allowed disabled:opacity-50"
                >
                  +
                </Button>
                {draft.items.length > 0 && (
                  <span
                    className={`text-xs ${
                      draft.items.length >= POST_LIMITS.items
                        ? "font-bold text-red-500"
                        : "text-gray-400"
                    }`}
                  >
                    {t("itemCount", {
                      count: formatter.number(draft.items.length),
                      max: formatter.number(POST_LIMITS.items),
                    })}
                  </span>
                )}
              </div>

              <div className="flex justify-end space-x-3 pt-4">
                <Button
                  type="button"
                  onClick={handleSubmitClick}
                  disabled={isSubmitting}
                  className="py-5 disabled:opacity-50"
                >
                  {isSubmitting
                    ? t("submitting")
                    : t(post ? "submitEdit" : "submit")}
                </Button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
