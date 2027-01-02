import { useRouter } from "@/i18n/navigation";
import React, { useState, useEffect, useRef, useCallback } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Post } from "@/app/types/schema";
import {
  Truck,
  MapPin,
  Phone,
  User,
  FileText,
  RotateCw,
  ArrowRight,
  ShieldCheck,
  AlertCircle,
  X,
  Edit3,
  Check,
} from "lucide-react";
import toast from "react-hot-toast";
import QuotationSummaryCard from "./QuotationSummaryCard";
import SandboxNotice from "./SandboxNotice";
import VehicleIcon from "./VehicleIcon";
import { useUser } from "@/app/contexts/UserContext";
import { useTranslations } from "next-intl";
import {
  DEFAULT_RECIPIENT_NAME,
  DEFAULT_SENDER_NAME,
  VEHICLE_TYPES,
  VEHICLE_SIZE_LIMITS,
  isVehicleType,
  type VehicleType,
  buildDriverRemarks,
} from "@/utils/lalamove";
import { useApiErrorMessage } from "@/hooks/useApiErrorMessage";
import { usePlaceAutocomplete } from "@/hooks/usePlaceAutocomplete";
import { ApiError } from "@/lib/apiError";
import { api } from "@/lib/api";
import type { Weave } from "@/lib/weave";
import {
  hasQuoteExpired,
  isPicked,
  isUnavailable,
  pickQuote,
  requestQuotes,
  type QuotationItem,
  type Quotes,
  type StopInput,
} from "@/lib/lalamoveQuotes";

interface OrderPlacementModalProps {
  isOpen: boolean;
  onClose: () => void;
  quotation: QuotationItem | null;
  allQuotations: Quotes;
  onQuotationsUpdate?: (
    quotes: Quotes,
    activeQuote: QuotationItem,
    pickup: StopInput,
    dropoff: StopInput,
  ) => void;
  post: Post;
  /** The stops `quotation` was made for. */
  pickup: StopInput;
  dropoff: StopInput;
  /** The approved Weaves the delivery can be for, and the one it is for, once known. */
  weaves: Weave[];
  weave: Weave | undefined;
  onPickWeave: (weaveId: number) => void;
  /** The Weave's Giver and Receiver, filled in until the user types another name. */
  senderName?: string;
  recipientName?: string;
  currentUser?: {
    username?: string;
    email?: string;
  } | null;
}

export const OrderPlacementModal: React.FC<OrderPlacementModalProps> = ({
  isOpen,
  onClose,
  quotation: initialQuotation,
  allQuotations,
  onQuotationsUpdate,
  post,
  pickup: initialPickup,
  dropoff: initialDropoff,
  weaves,
  weave,
  onPickWeave,
  senderName: giverName = DEFAULT_SENDER_NAME,
  recipientName: receiverName = DEFAULT_RECIPIENT_NAME,
  currentUser,
}) => {
  const router = useRouter();
  const t = useTranslations("Lalamove");
  const apiErrorMessage = useApiErrorMessage();

  const [currentQuotation, setCurrentQuotation] =
    useState<QuotationItem | null>(initialQuotation);
  const [quotesMap, setQuotesMap] = useState<Quotes>(allQuotations);
  const [isQuoteExpired, setIsQuoteExpired] = useState(false);

  // 地址狀態
  const [pickup, setPickup] = useState(initialPickup);
  const [dropoff, setDropoff] = useState(initialDropoff);
  // 目前報價的起訖點：取消修改時還原
  const [quotedStops, setQuotedStops] = useState({
    pickup: initialPickup,
    dropoff: initialDropoff,
  });
  const [isEditingAddresses, setIsEditingAddresses] = useState(false);
  const [isRecalculating, setIsRecalculating] = useState(false);

  // 聯絡人狀態
  const [typedSender, setSenderName] = useState<string>();
  const senderName = typedSender ?? giverName;
  const [senderPhone, setSenderPhone] = useState("+886912345678");
  const [senderFloorUnit, setSenderFloorUnit] = useState("");
  const [senderRemarks, setSenderRemarks] = useState("");

  const [typedRecipient, setRecipientName] = useState<string>();
  const recipientName = typedRecipient ?? receiverName;
  const [recipientPhone, setRecipientPhone] = useState("+886987654321");
  const [recipientFloorUnit, setRecipientFloorUnit] = useState("");
  const [recipientRemarks, setRecipientRemarks] = useState("");

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");

  const handleExpireChange = useCallback((expired: boolean) => {
    setIsQuoteExpired(expired);
  }, []);

  // 當彈窗開啟瞬間初始化表單資料（避免在彈窗內部重算時被重新覆蓋）
  const prevIsOpenRef = useRef(isOpen);
  const recalculationRef = useRef(0);
  useEffect(() => {
    const wasJustOpened = !prevIsOpenRef.current && isOpen;
    if (prevIsOpenRef.current !== isOpen) {
      // 關閉後才回來的報價作廢：外層的地址可能已經改了
      recalculationRef.current++;
      setIsRecalculating(false);
    }
    prevIsOpenRef.current = isOpen;

    if (wasJustOpened) {
      setCurrentQuotation(initialQuotation);
      setQuotesMap(allQuotations);
      setPickup(initialPickup);
      setDropoff(initialDropoff);
      setQuotedStops({ pickup: initialPickup, dropoff: initialDropoff });
      setIsQuoteExpired(false);
      setIsEditingAddresses(false);
      setErrorMessage("");
    }
  }, [isOpen, initialQuotation, allQuotations, initialPickup, initialDropoff]);

  const originInputRef = usePlaceAutocomplete(setPickup);
  const destInputRef = usePlaceAutocomplete(setDropoff);

  const stopEditing = () => {
    setPickup(quotedStops.pickup);
    setDropoff(quotedStops.dropoff);
    setIsEditingAddresses(false);
    setErrorMessage("");
  };

  // 起訖點以報價為準：訂單會照報價的地址成立
  const [quotedPickup, quotedDropoff] = [
    quotedStops.pickup,
    quotedStops.dropoff,
  ].map(({ address }, i) => currentQuotation?.stops?.[i]?.address ?? address);

  // 批量重新試算所有車型運費（並更新 quotesMap 與 currentQuotation）
  const handleBatchRecalculate = async (targetServiceType?: string) => {
    if (!pickup.address.trim() || !dropoff.address.trim()) {
      setErrorMessage(t("order.addressesRequired"));
      return;
    }
    if (!isPicked(pickup) || !isPicked(dropoff)) {
      setErrorMessage(t("quotation.pickPlaceError"));
      return;
    }

    const recalculation = ++recalculationRef.current;
    const isCurrent = () => recalculation === recalculationRef.current;
    try {
      setIsRecalculating(true);
      setErrorMessage("");

      const quotes = await requestQuotes(pickup, dropoff);
      if (!isCurrent()) return;
      setQuotesMap(quotes);
      setQuotedStops({ pickup, dropoff });
      setIsQuoteExpired(false);
      setIsEditingAddresses(false);

      const activeType =
        targetServiceType || currentQuotation?.serviceType || "MOTORCYCLE";
      const activeQuote = pickQuote(quotes, activeType);

      if (activeQuote) {
        setCurrentQuotation(activeQuote);
        onQuotationsUpdate?.(quotes, activeQuote, pickup, dropoff);
      }

      if (activeQuote && isUnavailable(quotes, activeType)) {
        toast.error(
          t("quotation.vehicleReplaced", {
            vehicle: t(`vehicles.${activeType as VehicleType}.name`),
            other: t(`vehicles.${activeQuote.serviceType as VehicleType}.name`),
          }),
        );
      } else {
        toast.success(t("order.allQuotesUpdated"));
      }
    } catch (err: unknown) {
      if (!isCurrent()) return;
      const msg = apiErrorMessage(err, t("order.recalculateFailed"));
      setErrorMessage(msg);
      toast.error(msg);
    } finally {
      if (isCurrent()) setIsRecalculating(false);
    }
  };

  // 切換配送車型：未過期時 0 秒無縫切換，過期或無快取時觸發批量請求
  const handleSwitchVehicle = (targetServiceType: string) => {
    if (targetServiceType === currentQuotation?.serviceType) return;
    const existing = quotesMap[targetServiceType];

    if (!isQuoteExpired && existing) {
      // 0ms 無縫切換
      setCurrentQuotation(existing);
      onQuotationsUpdate?.(
        quotesMap,
        existing,
        quotedStops.pickup,
        quotedStops.dropoff,
      );
      // const vehicleObj = VEHICLE_OPTIONS.find(
      //   (v) => v.id === targetServiceType,
      // );
      // toast.success(`已切換為 ${vehicleObj?.name || targetServiceType}`);
    } else {
      // 已過期或無快取 -> 批量重新請求所有車種
      handleBatchRecalculate(targetServiceType);
    }
  };

  // 格式化電話
  const formatPhone = (phone: string): string => {
    let p = phone.trim();
    if (p.startsWith("09")) {
      p = "+886" + p.slice(1);
    }
    if (!p.startsWith("+")) {
      p = "+886" + p;
    }
    return p;
  };

  const { user: contextUser } = useUser();
  const effectiveUser = currentUser || contextUser;

  const handleSubmitOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage("");

    // 檢查登入狀態，未登入則引導至登入頁面並記錄 returnTo
    if (!effectiveUser) {
      const currentPath =
        typeof window !== "undefined"
          ? window.location.pathname + window.location.search
          : "/";
      toast.error(t("order.signInToCheckout"));
      router.push(`/signin?returnTo=${encodeURIComponent(currentPath)}`);
      return;
    }

    if (!currentQuotation) {
      setErrorMessage(t("order.quoteRequired"));
      return;
    }
    if (isQuoteExpired || hasQuoteExpired(currentQuotation)) {
      setErrorMessage(t("order.quoteExpiredError"));
      setIsQuoteExpired(true);
      return;
    }
    if (!weave) {
      setErrorMessage(t("order.weaveRequired"));
      return;
    }
    if (!senderName.trim()) {
      setErrorMessage(t("order.senderNameRequired"));
      return;
    }
    if (!senderPhone.trim()) {
      setErrorMessage(t("order.senderPhoneRequired"));
      return;
    }
    if (!recipientName.trim()) {
      setErrorMessage(t("order.recipientNameRequired"));
      return;
    }
    if (!recipientPhone.trim()) {
      setErrorMessage(t("order.recipientPhoneRequired"));
      return;
    }

    try {
      setIsSubmitting(true);

      // 呼叫金流結帳 API
      const checkoutPayload = {
        postId: post.id,
        weaveId: weave.id,
        // 價格、期限、車型與起訖點由 server 依報價決定
        quotationId: currentQuotation.quotationId,
        pickupRemarks: buildDriverRemarks(senderFloorUnit, senderRemarks),
        dropoffRemarks: buildDriverRemarks(
          recipientFloorUnit,
          recipientRemarks,
        ),
        senderName: senderName.trim(),
        senderPhone: formatPhone(senderPhone),
        recipientName: recipientName.trim(),
        recipientPhone: formatPhone(recipientPhone),
      };

      let data: {
        success: boolean;
        session?: {
          formData?: { MerchantTradeNo?: string };
          htmlForm?: string;
        };
      };
      try {
        data = await api("/api/payments/checkout", {
          method: "POST",
          body: checkoutPayload,
        });
      } catch (err) {
        // 若未登入或 Session 過期，自動跳轉至登入頁面並帶上 returnTo
        if (err instanceof ApiError && err.status === 401) {
          const currentPath =
            typeof window !== "undefined"
              ? window.location.pathname + window.location.search
              : "/";
          toast.error(t("order.sessionExpired"));
          router.push(`/signin?returnTo=${encodeURIComponent(currentPath)}`);
          return;
        }
        throw err;
      }

      if (!data.success) throw new ApiError(data);

      // 儲存 MerchantTradeNo 與當前貼文網址到 sessionStorage，供付款後查詢與返回
      const tradeNo = data.session?.formData?.MerchantTradeNo;
      if (typeof window !== "undefined") {
        if (tradeNo) sessionStorage.setItem("lastMerchantTradeNo", tradeNo);
        sessionStorage.setItem(
          "lastPostUrl",
          window.location.pathname + window.location.search,
        );
      }

      toast.success(t("order.redirectingToPayment"));

      // 注入綠界自動跳轉 Form 並送出，瀏覽器將被導向綠界付款頁
      const htmlForm = data.session?.htmlForm as string | undefined;
      if (htmlForm) {
        const container = document.createElement("div");
        container.innerHTML = htmlForm;
        document.body.appendChild(container);
        const form = container.querySelector("form");
        if (form) {
          form.submit();
          return; // 頁面即將跳轉，不需再執行後續程式
        }
      }

      setErrorMessage(t("order.paymentFormMissing"));
      toast.error(t("order.paymentFormMissing"));
    } catch (err: unknown) {
      console.error("Checkout failed:", err);
      const msg = apiErrorMessage(err, t("order.orderFailed"));
      setErrorMessage(msg);
      toast.error(msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!currentQuotation) return null;

  return (
    <Dialog.Root
      open={isOpen}
      onOpenChange={(open: boolean) => !open && onClose()}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[200] bg-black/60 backdrop-blur-sm" />
        <Dialog.Content
          onPointerDownOutside={(e) => {
            const target = e.target as HTMLElement;
            if (target?.closest?.(".pac-container")) {
              e.preventDefault();
            }
          }}
          onInteractOutside={(e) => {
            const target = e.target as HTMLElement;
            if (target?.closest?.(".pac-container")) {
              e.preventDefault();
            }
          }}
          className="fixed left-1/2 top-1/2 z-[201] max-h-[92vh] w-[94vw] max-w-xl -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-3xl bg-white p-5 shadow-2xl focus:outline-none sm:p-6"
        >
          {/* Ensure Google Autocomplete suggestions stay on top of the dialog and accept clicks */}
          <style>{`
            .pac-container {
              z-index: 999999 !important;
              pointer-events: auto !important;
            }
          `}</style>
          <div className="flex items-start justify-between pb-2">
            <div className="flex items-center gap-2.5 text-orange-600">
              <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-orange-100 text-orange-600">
                <Truck className="h-5 w-5" />
              </div>
              <div>
                <Dialog.Title className="text-base font-bold text-gray-900 sm:text-lg">
                  {t("order.title")}
                </Dialog.Title>
                <Dialog.Description className="text-xs text-gray-500">
                  {t("order.description")}
                </Dialog.Description>
              </div>
            </div>
            <Dialog.Close
              onClick={onClose}
              className="rounded-full p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-600"
            >
              <X className="h-5 w-5" />
            </Dialog.Close>
          </div>

          <SandboxNotice showTestCard className="mb-3" />

          <form onSubmit={handleSubmitOrder} className="mt-2 space-y-3.5">
            {/* 同一篇貼文有多筆 Weave：先選這次送哪一筆，訂單只給那筆的兩造看 */}
            {(weaves.length > 1 || !weave) && (
              <label className="block rounded-2xl border border-gray-200 p-3.5 text-xs font-bold text-gray-900">
                {t("order.weave")}
                <select
                  required
                  value={weave?.id ?? ""}
                  onChange={(e) => {
                    onPickWeave(Number(e.target.value));
                    setSenderName(undefined);
                    setRecipientName(undefined);
                  }}
                  className="mt-2 w-full rounded-xl border border-gray-200 bg-white p-2 text-xs font-normal focus:border-orange-500 focus:outline-none"
                >
                  <option value="" disabled>
                    {t("order.weavePlaceholder")}
                  </option>
                  {weaves.map(({ id, giver_name, receiver_name, items }) => (
                    <option key={id} value={id}>
                      {[
                        `${giver_name} → ${receiver_name}`,
                        ...(items ?? []).flatMap(({ title }) => title ?? []),
                      ].join(" · ")}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {/* 1. 取件 / 寄件人資訊 */}
            <div className="rounded-2xl border border-gray-200 p-3.5">
              <div className="mb-2.5 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <div className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
                    <MapPin className="h-3 w-3" />
                  </div>
                  <h4 className="text-xs font-bold text-gray-900">
                    {t("order.senderSection")}
                  </h4>
                </div>

                {!isEditingAddresses ? (
                  <button
                    type="button"
                    onClick={() => setIsEditingAddresses(true)}
                    className="flex items-center gap-1 text-[11px] font-semibold text-orange-600 hover:text-orange-700"
                  >
                    <Edit3 className="h-3 w-3" />
                    {t("order.editAddress")}
                  </button>
                ) : null}
              </div>

              {/* 地址區塊（支援直接編輯與重新試算） */}
              {isEditingAddresses ? (
                <div className="mb-3 space-y-2 rounded-xl border border-orange-200/60 bg-orange-50/50 p-2.5">
                  <label className="block text-[11px] font-semibold text-orange-800">
                    {t("order.editPickupAddress")}
                  </label>
                  <input
                    ref={originInputRef}
                    type="text"
                    value={pickup.address}
                    onChange={(e) => setPickup({ address: e.target.value })}
                    disabled={isRecalculating}
                    placeholder={t("order.pickupAddressPlaceholder")}
                    className="w-full rounded-xl border border-gray-200 bg-white p-2 text-xs focus:border-orange-500 focus:outline-none"
                  />
                </div>
              ) : (
                <p className="mb-3 rounded-xl bg-gray-50 p-2 text-xs text-gray-600">
                  <span className="font-semibold text-gray-700">
                    {t("order.pickupAddress")}
                  </span>
                  {quotedPickup}
                </p>
              )}

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-gray-600">
                    {t("order.senderName")}{" "}
                    <span className="text-red-500">*</span>
                  </label>
                  <div className="relative">
                    <User className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-gray-400" />
                    <input
                      type="text"
                      required
                      value={senderName}
                      onChange={(e) => setSenderName(e.target.value)}
                      placeholder={t("order.senderNamePlaceholder")}
                      className="w-full rounded-xl border border-gray-200 py-1.5 pl-8 pr-3 text-xs focus:border-orange-500 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-medium text-gray-600">
                    {t("order.senderPhone")}{" "}
                    <span className="text-red-500">*</span>
                  </label>
                  <div className="relative">
                    <Phone className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-gray-400" />
                    <input
                      type="tel"
                      required
                      value={senderPhone}
                      onChange={(e) => setSenderPhone(e.target.value)}
                      placeholder={t("order.senderPhonePlaceholder")}
                      className="w-full rounded-xl border border-gray-200 py-1.5 pl-8 pr-3 text-xs focus:border-orange-500 focus:outline-none"
                    />
                  </div>
                </div>
              </div>

              <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-gray-600">
                    {t("order.pickupFloorUnit")}
                  </label>
                  <input
                    type="text"
                    value={senderFloorUnit}
                    onChange={(e) => setSenderFloorUnit(e.target.value)}
                    placeholder={t("order.pickupFloorUnitPlaceholder")}
                    className="w-full rounded-xl border border-gray-200 px-3 py-1.5 text-xs focus:border-orange-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-medium text-gray-600">
                    {t("order.pickupRemarks")}
                  </label>
                  <div className="relative">
                    <FileText className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-gray-400" />
                    <input
                      type="text"
                      value={senderRemarks}
                      onChange={(e) => setSenderRemarks(e.target.value)}
                      placeholder={t("order.pickupRemarksPlaceholder")}
                      className="w-full rounded-xl border border-gray-200 py-1.5 pl-8 pr-3 text-xs focus:border-orange-500 focus:outline-none"
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* 2. 送達 / 收件人資訊 */}
            <div className="rounded-2xl border border-gray-200 p-3.5">
              <div className="mb-2.5 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <div className="flex h-5 w-5 items-center justify-center rounded-full bg-orange-100 text-orange-700">
                    <MapPin className="h-3 w-3" />
                  </div>
                  <h4 className="text-xs font-bold text-gray-900">
                    {t("order.recipientSection")}
                  </h4>
                </div>

                {!isEditingAddresses ? (
                  <button
                    type="button"
                    onClick={() => setIsEditingAddresses(true)}
                    className="flex items-center gap-1 text-[11px] font-semibold text-orange-600 hover:text-orange-700"
                  >
                    <Edit3 className="h-3 w-3" />
                    {t("order.editAddress")}
                  </button>
                ) : null}
              </div>

              {/* 地址區塊（支援直接編輯與重新試算） */}
              {isEditingAddresses ? (
                <div className="mb-3 space-y-2 rounded-xl border border-orange-200/60 bg-orange-50/50 p-2.5">
                  <label className="block text-[11px] font-semibold text-orange-800">
                    {t("order.editDropoffAddress")}
                  </label>
                  <input
                    ref={destInputRef}
                    type="text"
                    value={dropoff.address}
                    onChange={(e) => setDropoff({ address: e.target.value })}
                    disabled={isRecalculating}
                    placeholder={t("order.dropoffAddressPlaceholder")}
                    className="w-full rounded-xl border border-gray-200 bg-white p-2 text-xs focus:border-orange-500 focus:outline-none"
                  />
                </div>
              ) : (
                <p className="mb-3 rounded-xl bg-gray-50 p-2 text-xs text-gray-600">
                  <span className="font-semibold text-gray-700">
                    {t("order.dropoffAddress")}
                  </span>
                  {quotedDropoff}
                </p>
              )}

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-gray-600">
                    {t("order.recipientName")}{" "}
                    <span className="text-red-500">*</span>
                  </label>
                  <div className="relative">
                    <User className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-gray-400" />
                    <input
                      type="text"
                      required
                      value={recipientName}
                      onChange={(e) => setRecipientName(e.target.value)}
                      placeholder={t("order.recipientNamePlaceholder")}
                      className="w-full rounded-xl border border-gray-200 py-1.5 pl-8 pr-3 text-xs focus:border-orange-500 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-medium text-gray-600">
                    {t("order.recipientPhone")}{" "}
                    <span className="text-red-500">*</span>
                  </label>
                  <div className="relative">
                    <Phone className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-gray-400" />
                    <input
                      type="tel"
                      required
                      value={recipientPhone}
                      onChange={(e) => setRecipientPhone(e.target.value)}
                      placeholder={t("order.recipientPhonePlaceholder")}
                      className="w-full rounded-xl border border-gray-200 py-1.5 pl-8 pr-3 text-xs focus:border-orange-500 focus:outline-none"
                    />
                  </div>
                </div>
              </div>

              <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-gray-600">
                    {t("order.dropoffFloorUnit")}
                  </label>
                  <input
                    type="text"
                    value={recipientFloorUnit}
                    onChange={(e) => setRecipientFloorUnit(e.target.value)}
                    placeholder={t("order.dropoffFloorUnitPlaceholder")}
                    className="w-full rounded-xl border border-gray-200 px-3 py-1.5 text-xs focus:border-orange-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-medium text-gray-600">
                    {t("order.dropoffRemarks")}
                  </label>
                  <div className="relative">
                    <FileText className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-gray-400" />
                    <input
                      type="text"
                      value={recipientRemarks}
                      onChange={(e) => setRecipientRemarks(e.target.value)}
                      placeholder={t("order.dropoffRemarksPlaceholder")}
                      className="w-full rounded-xl border border-gray-200 py-1.5 pl-8 pr-3 text-xs focus:border-orange-500 focus:outline-none"
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* 若處於編輯地址模式，顯示「確認新地址並重新計算運費」按鈕 */}
            {isEditingAddresses && (
              <div className="flex items-center justify-end gap-2 rounded-2xl bg-orange-50 p-3">
                <button
                  type="button"
                  onClick={stopEditing}
                  disabled={isRecalculating}
                  className="rounded-xl border border-gray-200 bg-white px-3 py-1.5 text-xs font-semibold text-gray-600 hover:bg-gray-50"
                >
                  {t("order.cancelEdit")}
                </button>
                <button
                  type="button"
                  onClick={() => handleBatchRecalculate()}
                  disabled={isRecalculating}
                  className="flex items-center gap-1.5 rounded-xl bg-orange-500 px-4 py-1.5 text-xs font-bold text-white shadow-sm hover:bg-orange-600 disabled:opacity-50"
                >
                  {isRecalculating ? (
                    <>
                      <RotateCw className="h-3.5 w-3.5 animate-spin" />
                      {t("order.recalculating")}
                    </>
                  ) : (
                    <>
                      <Check className="h-3.5 w-3.5" />
                      {t("order.saveAndRecalculate")}
                    </>
                  )}
                </button>
              </div>
            )}

            {/* 3. 配送車型切換 (Vehicle Selector) */}
            <div className="rounded-2xl border border-gray-200 bg-gray-50/70 p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs font-bold text-gray-800">
                  {t("order.selectVehicle")}
                </span>
                {isRecalculating && (
                  <span className="flex items-center gap-1 text-[11px] font-semibold text-orange-600">
                    <RotateCw className="h-3 w-3 animate-spin" />
                    {t("order.recalculating")}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {VEHICLE_TYPES.map((id) => {
                  const isSelected = currentQuotation.serviceType === id;
                  const quoteForVehicle = quotesMap[id];

                  return (
                    <button
                      key={id}
                      type="button"
                      disabled={isRecalculating || !quoteForVehicle}
                      onClick={() => handleSwitchVehicle(id)}
                      className={`flex flex-col items-center justify-center rounded-xl border p-2.5 text-center transition-all ${
                        isSelected
                          ? "border-orange-500 bg-orange-50/90 text-orange-700 shadow-sm ring-2 ring-orange-400/30"
                          : "border-gray-200 bg-white text-gray-600 hover:border-gray-300 hover:bg-gray-50"
                      } disabled:opacity-50`}
                    >
                      <div
                        className={`mb-1 flex h-7 w-7 items-center justify-center rounded-lg ${
                          isSelected
                            ? "bg-orange-500 text-white"
                            : "bg-gray-100 text-gray-500"
                        }`}
                      >
                        <VehicleIcon vehicle={id} />
                      </div>
                      <span className="text-xs font-bold">
                        {t(`vehicles.${id}.name`)}
                      </span>
                      <span className="mt-0.5 text-[10px] text-gray-400">
                        {t("order.vehicleDescription", {
                          size: VEHICLE_SIZE_LIMITS[id],
                          weight: t(`vehicles.${id}.weightLimit`),
                          useCase: t(`vehicles.${id}.useCase`),
                        })}
                      </span>
                      {quoteForVehicle ? (
                        <span className="mt-1 font-ddin text-[11px] font-extrabold text-orange-600">
                          NT$ {quoteForVehicle.priceBreakdown?.total || 0}
                        </span>
                      ) : (
                        <span className="mt-1 text-[10px] text-gray-500">
                          {t("quotation.vehicleUnavailable")}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 4. 運費摘要卡片 (Order Summary Pill - Shared Component) */}
            <QuotationSummaryCard
              variant="pill"
              quotation={currentQuotation}
              vehicleName={
                isVehicleType(currentQuotation.serviceType)
                  ? t(`vehicles.${currentQuotation.serviceType}.name`)
                  : currentQuotation.serviceName || currentQuotation.serviceType
              }
              postTitle={post.title}
              originAddress={quotedPickup}
              destinationAddress={quotedDropoff}
              onExpireChange={handleExpireChange}
              onRecalculate={() => handleBatchRecalculate()}
              isRecalculating={isRecalculating}
              showSmallRecalculateButton={true}
              showBreakdownToggle={true}
            />

            {/* 5. 錯誤訊息與送出 / 取消按鈕 */}
            {errorMessage && (
              <div className="flex items-center gap-2 rounded-2xl bg-red-50 p-2.5 text-xs text-red-600">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{errorMessage}</span>
              </div>
            )}

            <div className="flex items-center justify-between border-t border-gray-100 pt-3">
              <div className="flex items-center gap-1.5 text-[11px] text-gray-500">
                <ShieldCheck className="h-4 w-4 text-emerald-500" />
                <span>{t("order.guarantee")}</span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={isSubmitting}
                  className="rounded-xl border border-gray-200 px-4 py-2 text-xs font-semibold text-gray-600 hover:bg-gray-50"
                >
                  {t("order.cancel")}
                </button>

                {isQuoteExpired ? (
                  <button
                    type="button"
                    onClick={() => handleBatchRecalculate()}
                    disabled={isRecalculating}
                    className="flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 px-5 py-2 text-xs font-bold text-white shadow-md shadow-orange-500/20 transition-all hover:from-amber-600 hover:to-orange-600 active:scale-[0.99] disabled:opacity-50"
                  >
                    <RotateCw
                      className={`h-3.5 w-3.5 ${isRecalculating ? "animate-spin" : ""}`}
                    />
                    {isRecalculating
                      ? t("order.recalculating")
                      : t("quoteExpiredRecalculate")}
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={isSubmitting || isEditingAddresses}
                    className="flex items-center gap-1.5 rounded-xl bg-green-600 px-5 py-2 text-xs font-bold text-white shadow-md shadow-green-600/25 transition-all hover:bg-green-700 active:scale-[0.99] disabled:opacity-50"
                  >
                    {isSubmitting ? (
                      <>
                        <RotateCw className="h-3.5 w-3.5 animate-spin" />
                        {t("order.connectingPayment")}
                      </>
                    ) : (
                      <>
                        <ShieldCheck className="h-3.5 w-3.5" />
                        {t("order.paySecurely", {
                          total: currentQuotation.priceBreakdown.total,
                        })}
                        <ArrowRight className="h-3.5 w-3.5" />
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

export default OrderPlacementModal;
