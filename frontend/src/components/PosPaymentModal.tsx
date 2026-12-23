// ==============================================================================
// Author: JAVITH, BAVANI 17-11-2026
// Project: Supermarket Retail POS
// Module: Modern Touch POS Payment Window (frmPayment.vb Parity)
// File: frontend/src/components/PosPaymentModal.tsx
// Description: Multi-Paymode Split Payment with:
//              - Paymode Grid (Cash, NETS, PayNow, CDC, Amex, Credit) from tblInvPaymode
//              - Status Display: TOTAL (Green), PAID (Yellow), BALANCE (Red)
//              - Fast Cash Presets ($2, $5, $10, $50, $100) from tblMaPayAmount (ENABLED ONLY FOR CASH)
//              - Digital Paymodes (NETS, PayNow, CDC, Cards) capped to Exact Bill Total / Balance (NO CHANGE ALLOWED)
//              - Modern POS Theme Matched 4x4 Touch Keypad (same as main POS billing screen)
//              - Dual Actions: Save & Print (F4) vs Save Without Print (F5)
// ==============================================================================

import React, { useState, useEffect, useRef } from 'react';
import {
  Modal,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
  Platform,
} from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';

export interface SplitPaymentLine {
  payMode: string;
  amount: number;
  slipNo?: string;
}

// JAVITH 19-12-2026,SuMu: Keep the configured payment names and require the external terminal's approval reference for digital tenders.
export function requiresExternalPaymentReference(payMode: string) {
  return /NETS|PAY\s*NOW|PAYWAY|CASH\s*CARD|FLASH\s*PAY|AMEX|MASTER|VISA|DINERS|EZ\s*LINK|MSWIPE|YEAH\s*PAY|\b(?:CARD|CDC|QR|UPI)\b/i.test(payMode);
}

// JAVITH 02-12-2026,SuMu, Bavani 02-12-2026,SuMu: Voucher redemption structures (frmPayingMode.vb / frmVoucher.vb parity)
export interface VoucherDiscountSelection {
  voucherCode: string;
  voucherAmount: number;
  denomination: number;
  voucherTotal: number;
}

export interface MemberVoucherSelection {
  voucherCode: string;
  voucherAmount: number;
  rpUsage: number;
  denomination: number;
  voucherTotal: number;
  usagePoints: number;
}

export interface VoucherRedemptionPayload {
  voucherDiscounts: VoucherDiscountSelection[];
  memberVouchers: MemberVoucherSelection[];
  appliedAsDiscount: number;
  discountRemarks: string;
}

interface InternalPayLine extends SplitPaymentLine {
  userEdited?: boolean;
  isVoucher?: boolean;
  isMember?: boolean;
}

interface PosPaymentModalProps {
  visible: boolean;
  onClose: () => void;
  grandTotal: number;
  hasItems: boolean;
  getBillTotalAfterVoucherDiscount: (discount: number) => number;
  availablePayModes: Array<{ PayMode: string; Description?: string; isVoucher?: boolean; isMember?: boolean }>;
  defaultPayMode?: string;
  customerCode?: string;
  availableCredit?: number;
  backendUrl?: string;
  redeemOnOpen?: boolean;
  onRedemptionOpened?: () => void;
  memberCode?: string;
  memberName?: string;
  memberPoints?: number;
  activeDepositNo?: string;
  activeDepositPaid?: number;
  onSaveAsDeposit?: (
    payments: SplitPaymentLine[],
    totalTendered: number,
    changeDue: number
  ) => Promise<void>;
  onLoadDeposit?: (depositNo: string) => Promise<void>;
  onPrintDeposit?: (depositNo: string) => Promise<void>;
  onCancelDeposit?: (depositNo: string) => void;
  onRequestCustomerSelect?: () => void;
  // JAVITH 19-12-2026,SuMu: Keep slip numbers and voucher selections. The shared sale handler derives tender and change from the payment lines.
  onCompleteSale: (
    payments: SplitPaymentLine[],
    shouldPrintReceipt: boolean,
    voucherPayload?: VoucherRedemptionPayload
  ) => Promise<void>;
}

export const PosPaymentModal: React.FC<PosPaymentModalProps> = ({
  visible,
  onClose,
  grandTotal,
  hasItems,
  getBillTotalAfterVoucherDiscount,
  availablePayModes,
  defaultPayMode = 'CASH',
  customerCode = 'CASH',
  availableCredit,
  backendUrl = '',
  redeemOnOpen, onRedemptionOpened,
  memberCode = '',
  memberName = '',
  memberPoints = 0,
  activeDepositNo = '',
  activeDepositPaid = 0,
  onSaveAsDeposit,
  onLoadDeposit,
  onPrintDeposit,
  onCancelDeposit,
  onRequestCustomerSelect,
  onCompleteSale,
}) => {
  const [payLines, setPayLines] = useState<InternalPayLine[]>([]);
  const [selectedPayModeIdx, setSelectedPayModeIdx] = useState<number>(0);
  const [activeInputString, setActiveInputString] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [activeField, setActiveField] = useState<'amount' | 'slip'>('amount');
  const replaceOnNextKeyRef = useRef<boolean>(true);
  const slipInputRefs = useRef<Record<number, any>>({});
  const amountInputRefs = useRef<Record<number, any>>({});

  // JAVITH 02-12-2026,SuMu, Bavani 02-12-2026,SuMu: Voucher & Member Point Redemption state
  const [showVoucherPanel, setShowVoucherPanel] = useState<boolean>(false);
  const [voucherTab, setVoucherTab] = useState<'regular' | 'member'>('regular');
  const [voucherLoading, setVoucherLoading] = useState<boolean>(false);
  const [voucherError, setVoucherError] = useState<string | null>(null);
  const [regularVoucherRows, setRegularVoucherRows] = useState<VoucherDiscountSelection[]>([]);
  const [memberVoucherRows, setMemberVoucherRows] = useState<MemberVoucherSelection[]>([]);
  const [appliedVoucherDiscounts, setAppliedVoucherDiscounts] = useState<VoucherDiscountSelection[]>([]);
  const [appliedMemberVouchers, setAppliedMemberVouchers] = useState<MemberVoucherSelection[]>([]);

  // JAVITH 02-12-2026,SuMu: Deposit Mode & Open Deposit Picker state (sp_DepositPayModeDetail / Sp_POS_PaymentByDeposit)
  const [isDepositMode, setIsDepositMode] = useState<boolean>(false);
  const [showDepositPanel, setShowDepositPanel] = useState<boolean>(false);
  const [depositLoading, setDepositLoading] = useState<boolean>(false);
  const [depositError, setDepositError] = useState<string | null>(null);
  const [openDeposits, setOpenDeposits] = useState<any[]>([]);

  // Initialize paymodes strictly from live database state (tblInvPaymode)
  useEffect(() => {
    if (visible) {
      setValidationError(null);
      setActiveField('amount');
      setShowVoucherPanel(false);
      setShowDepositPanel(false);
      setIsDepositMode(false);
      setDepositError(null);
      setVoucherError(null);
      setAppliedVoucherDiscounts([]);
      setAppliedMemberVouchers([]);
      const modes = availablePayModes || [];
      const defaultIdxFound = modes.findIndex(
        pm => (pm.PayMode || '').trim().toUpperCase() === (defaultPayMode || '').trim().toUpperCase()
      );
      const activeIdx = defaultIdxFound >= 0 ? defaultIdxFound : 0;
      const initialPayable = Math.max(0, parseFloat((grandTotal - Number(activeDepositPaid || 0)).toFixed(2)));

      const initialLines: InternalPayLine[] = modes.map((pm, idx) => ({
        payMode: (pm.PayMode || '').trim(),
        amount: idx === activeIdx ? initialPayable : 0,
        slipNo: '',
        userEdited: false,
        isVoucher: Boolean(pm.isVoucher),
        isMember: Boolean(pm.isMember),
      }));

      setPayLines(initialLines);
      setSelectedPayModeIdx(activeIdx);
      setActiveInputString(String(initialPayable.toFixed(2)));
      replaceOnNextKeyRef.current = true;
      setIsSubmitting(false);
    }
  }, [visible, grandTotal, availablePayModes, defaultPayMode, activeDepositPaid]);

  // Derived Voucher & Deposit Calculations
  const hasRegularVoucherPaymode = payLines.some(p => p.isVoucher);
  const hasMemberVoucherPaymode = payLines.some(p => p.isMember);
  const appliedRegVoucherTotal = appliedVoucherDiscounts.reduce((acc, v) => acc + (Number(v.voucherTotal) || 0), 0);
  const appliedMemVoucherTotal = appliedMemberVouchers.reduce((acc, v) => acc + (Number(v.voucherTotal) || 0), 0);
  const nonPaymodeVoucherDiscount = parseFloat(
    (
      (!hasRegularVoucherPaymode ? appliedRegVoucherTotal : 0) +
      (!hasMemberVoucherPaymode ? appliedMemVoucherTotal : 0)
    ).toFixed(2)
  );
  const depositAlreadyPaid = Number(activeDepositPaid || 0);
  const payableTotal = Math.max(
    0,
    parseFloat((getBillTotalAfterVoucherDiscount(nonPaymodeVoucherDiscount) - depositAlreadyPaid).toFixed(2))
  );

  // Derived Calculations
  const currentSelectedMode = payLines[selectedPayModeIdx]?.payMode?.toUpperCase() || 'CASH';
  const isCashSelected = currentSelectedMode === 'CASH';

  const totalPaid = payLines.reduce((acc, curr) => acc + (Number(curr.amount) || 0), 0);
  const balanceRemaining = parseFloat((payableTotal - totalPaid).toFixed(2));
  const changeDue = totalPaid > payableTotal ? parseFloat((totalPaid - payableTotal).toFixed(2)) : 0;

  // Max allowed for current line: For non-cash (NETS, PayNow, CDC, Credit), amount cannot exceed remaining balance
  const otherLinesTotal = payLines.reduce((acc, curr, idx) => {
    if (idx === selectedPayModeIdx) return acc;
    return acc + (Number(curr.amount) || 0);
  }, 0);
  const maxAllowedForSelected = isCashSelected ? 999999 : Math.max(0, parseFloat((payableTotal - otherLinesTotal).toFixed(2)));

  // Fetch voucher catalogs & open voucher drawer (frmPayingMode.vb / frmVoucher.vb parity)
  const openVoucherRedemptionModal = async (preferredTab: 'regular' | 'member' = 'regular') => {
    setValidationError(null);
    setVoucherError(null);
    const activeTab = preferredTab;
    setVoucherTab(activeTab);
    setShowVoucherPanel(true);

    if (!backendUrl) {
      setVoucherError('Backend URL is not configured.');
      return;
    }

    try {
      setVoucherLoading(true);
      const cleanMem = String(memberCode || '').trim();
      const [regRes, memRes] = await Promise.all([
        fetch(`${backendUrl}/api/paymode/vouchers`),
        cleanMem && cleanMem.toUpperCase() !== 'CASH'
          ? fetch(`${backendUrl}/api/paymode/member-vouchers?points=${encodeURIComponent(Number(memberPoints) || 0)}`)
          : Promise.resolve(null),
      ]);

      const regData = await regRes.json();
      if (regRes.ok && regData.success) {
        const mappedReg: VoucherDiscountSelection[] = (regData.vouchers || []).map((v: any) => {
          const vCode = String(v.VoucherCode || '').trim();
          const vAmt = Number(v.VAmount || 0);
          const existing = appliedVoucherDiscounts.find(a => a.voucherCode === vCode);
          const qty = existing ? existing.denomination : 0;
          return {
            voucherCode: vCode,
            voucherAmount: vAmt,
            denomination: qty,
            voucherTotal: parseFloat((vAmt * qty).toFixed(2)),
          };
        });
        setRegularVoucherRows(mappedReg);
      }

      if (memRes) {
        const memData = await memRes.json();
        if (memRes.ok && memData.success) {
          const mappedMem: MemberVoucherSelection[] = (memData.memberVouchers || []).map((mv: any) => {
            const mvCode = String(mv.VoucherCode || '').trim();
            const mvAmt = Number(mv.VAmount || 0);
            const rp = Number(mv.RPUsage || 0);
            const existing = appliedMemberVouchers.find(a => a.voucherCode === mvCode);
            const qty = existing ? existing.denomination : 0;
            return {
              voucherCode: mvCode,
              voucherAmount: mvAmt,
              rpUsage: rp,
              denomination: qty,
              voucherTotal: parseFloat((mvAmt * qty).toFixed(2)),
              usagePoints: parseFloat((rp * qty).toFixed(2)),
            };
          });
          setMemberVoucherRows(mappedMem);
        }
      } else {
        setMemberVoucherRows([]);
      }
    } catch (err: any) {
      setVoucherError(err.message || 'Failed to load vouchers.');
    } finally {
      setVoucherLoading(false);
    }
  };

  // JAVITH 23-12-2026,SuMu: frmPos1.vb Ctrl+F5 opens member vouchers once. Keep the normal redemption checks.
  const redemptionOpened = useRef(false);
  useEffect(() => {
    if (!visible || !redeemOnOpen) {
      redemptionOpened.current = false;
      return;
    }
    if (redemptionOpened.current) return;
    redemptionOpened.current = true;
    onRedemptionOpened?.();
    void openVoucherRedemptionModal('member');
  }, [visible, redeemOnOpen]);

  const updateVoucherRowQty = (tab: 'regular' | 'member', index: number, delta: number) => {
    setVoucherError(null);
    if (tab === 'regular') {
      setRegularVoucherRows(prev => {
        const updated = prev.map((row, i) => {
          if (i !== index) return row;
          const nextQty = Math.max(0, row.denomination + delta);
          return {
            ...row,
            denomination: nextQty,
            voucherTotal: parseFloat((row.voucherAmount * nextQty).toFixed(2)),
          };
        });
        const newRegTotal = updated.reduce((s, r) => s + r.voucherTotal, 0);
        const curMemTotal = memberVoucherRows.reduce((s, r) => s + r.voucherTotal, 0);
        if (newRegTotal + curMemTotal > grandTotal) {
          setVoucherError(`Total voucher amount ($${(newRegTotal + curMemTotal).toFixed(2)}) cannot exceed Bill Total ($${grandTotal.toFixed(2)}).`);
          return prev;
        }
        return updated;
      });
    } else {
      setMemberVoucherRows(prev => {
        const updated = prev.map((row, i) => {
          if (i !== index) return row;
          const nextQty = Math.max(0, row.denomination + delta);
          return {
            ...row,
            denomination: nextQty,
            voucherTotal: parseFloat((row.voucherAmount * nextQty).toFixed(2)),
            usagePoints: parseFloat((row.rpUsage * nextQty).toFixed(2)),
          };
        });
        const totalPts = updated.reduce((s, r) => s + r.usagePoints, 0);
        if (totalPts > Number(memberPoints || 0)) {
          setVoucherError(`Redemption points (${totalPts}) exceed available member points (${Number(memberPoints || 0)}).`);
          return prev;
        }
        const curRegTotal = regularVoucherRows.reduce((s, r) => s + r.voucherTotal, 0);
        const newMemTotal = updated.reduce((s, r) => s + r.voucherTotal, 0);
        if (curRegTotal + newMemTotal > grandTotal) {
          setVoucherError(`Total voucher amount ($${(curRegTotal + newMemTotal).toFixed(2)}) cannot exceed Bill Total ($${grandTotal.toFixed(2)}).`);
          return prev;
        }
        return updated;
      });
    }
  };

  const handleApplyVouchers = () => {
    const chosenReg = regularVoucherRows.filter(r => r.denomination > 0);
    const chosenMem = memberVoucherRows.filter(r => r.denomination > 0);
    const regTot = parseFloat(chosenReg.reduce((s, r) => s + r.voucherTotal, 0).toFixed(2));
    const memTot = parseFloat(chosenMem.reduce((s, r) => s + r.voucherTotal, 0).toFixed(2));
    const memPtsTot = parseFloat(chosenMem.reduce((s, r) => s + r.usagePoints, 0).toFixed(2));

    if (memPtsTot > Number(memberPoints || 0)) {
      setVoucherError(`Redemption points (${memPtsTot}) exceed available member points (${Number(memberPoints || 0)}).`);
      return;
    }
    if (regTot + memTot > grandTotal) {
      setVoucherError(`Total voucher amount ($${(regTot + memTot).toFixed(2)}) cannot exceed Bill Total ($${grandTotal.toFixed(2)}).`);
      return;
    }

    setAppliedVoucherDiscounts(chosenReg);
    setAppliedMemberVouchers(chosenMem);

    const nextNonPaymodeDisc = parseFloat(
      ((!hasRegularVoucherPaymode ? regTot : 0) + (!hasMemberVoucherPaymode ? memTot : 0)).toFixed(2)
    );
    // JAVITH 19-12-2026,SuMu: Keep voucher pay modes and discounts while applying the paid deposit to the auto-filled tender.
    const nextPayable = Math.max(0, parseFloat((getBillTotalAfterVoucherDiscount(nextNonPaymodeDisc) - depositAlreadyPaid).toFixed(2)));
    const remainingCashOrSelected = Math.max(
      0,
      parseFloat((nextPayable - (hasRegularVoucherPaymode ? regTot : 0) - (hasMemberVoucherPaymode ? memTot : 0)).toFixed(2))
    );

    setPayLines(prev => {
      const cashIdx = prev.findIndex(p => p.payMode.toUpperCase() === 'CASH');
      const fallbackIdx = cashIdx >= 0 ? cashIdx : selectedPayModeIdx;
      return prev.map((line, i) => {
        if (line.isVoucher) {
          return { ...line, amount: regTot, userEdited: regTot > 0 };
        }
        if (line.isMember) {
          return { ...line, amount: memTot, userEdited: memTot > 0 };
        }
        if (i === fallbackIdx && !line.userEdited) {
          return { ...line, amount: remainingCashOrSelected, userEdited: false };
        }
        return line;
      });
    });

    setActiveInputString(remainingCashOrSelected.toFixed(2));
    replaceOnNextKeyRef.current = true;
    setShowVoucherPanel(false);
  };

  const handleClearVouchers = () => {
    // Keep manually edited lines and restore the amount still due after the deposit.
    const payableWithoutVouchers = Math.max(0, parseFloat((grandTotal - depositAlreadyPaid).toFixed(2)));
    setVoucherError(null);
    setRegularVoucherRows(prev => prev.map(r => ({ ...r, denomination: 0, voucherTotal: 0 })));
    setMemberVoucherRows(prev => prev.map(r => ({ ...r, denomination: 0, voucherTotal: 0, usagePoints: 0 })));
    setAppliedVoucherDiscounts([]);
    setAppliedMemberVouchers([]);
    setPayLines(prev =>
      prev.map((line, i) => {
        if (line.isVoucher || line.isMember) {
          return { ...line, amount: 0, userEdited: false };
        }
        if (i === selectedPayModeIdx && !line.userEdited) {
          return { ...line, amount: payableWithoutVouchers, userEdited: false };
        }
        return line;
      })
    );
    setActiveInputString(payableWithoutVouchers.toFixed(2));
    replaceOnNextKeyRef.current = true;
    setShowVoucherPanel(false);
  };

  // When cashier taps on a paymode row or its Slip / Ref input (exact VB.NET frmPayment.vb CValueExists behavior)
  // - Any other row that was only auto-filled (userEdited === false) resets to 0.00
  // - Any row the cashier explicitly typed/picked (userEdited === true) keeps its amount (split pay)
  // - The tapped row auto-fills the remaining balance if not yet manually edited
  const handleSelectPaymodeRow = (idx: number, targetField: 'amount' | 'slip' = 'amount') => {
    setValidationError(null);
    const targetMode = payLines[idx]?.payMode?.toUpperCase() || '';
    const isTargetCash = targetMode === 'CASH';
    setActiveField(targetField === 'slip' && !isTargetCash ? 'slip' : 'amount');

    if (selectedPayModeIdx === idx && targetField === 'slip') {
      return;
    }

    setSelectedPayModeIdx(idx);

    // Credit Sale check: If CREDIT mode is selected and customer is CASH or unselected, prompt customer selection
    if (targetMode === 'CREDIT' && (!customerCode || customerCode.toUpperCase() === 'CASH')) {
      if (onRequestCustomerSelect) {
        onRequestCustomerSelect();
      }
    }

    // JAVITH 02-12-2026,SuMu, Bavani 02-12-2026,SuMu: Open Voucher / Member Point picker on isVoucher/isMember paymode tap
    if (payLines[idx]?.isVoucher && targetField === 'amount') {
      openVoucherRedemptionModal('regular');
    } else if (payLines[idx]?.isMember && targetField === 'amount') {
      if (!memberCode || memberCode.toUpperCase() === 'CASH') {
        setValidationError('Please attach a Member first to redeem Member Point Vouchers.');
      } else {
        openVoucherRedemptionModal('member');
      }
    }

    const editedOtherTotal = payLines.reduce((acc, curr, i) => {
      if (i !== idx && curr.userEdited) {
        return acc + (Number(curr.amount) || 0);
      }
      return acc;
    }, 0);
    const remaining = Math.max(0, parseFloat((payableTotal - editedOtherTotal).toFixed(2)));
    const keepTargetEdited = Boolean(payLines[idx]?.userEdited);
    const targetAmount = keepTargetEdited ? Number(payLines[idx]?.amount || 0) : remaining;

    setPayLines(prev =>
      prev.map((line, i) => {
        if (i === idx) {
          return {
            ...line,
            amount: targetAmount,
            userEdited: keepTargetEdited,
          };
        }
        return line.userEdited
          ? line
          : {
              ...line,
              amount: 0,
              userEdited: false,
            };
      })
    );

    setActiveInputString(targetAmount.toFixed(2));
    replaceOnNextKeyRef.current = true;
  };

  // Handle Numeric Keypad (writes into Slip / Ref if Ref # is active, otherwise Amount)
  const handleKeypadPress = (val: string) => {
    setValidationError(null);

    if (activeField === 'slip' && !isCashSelected) {
      const currentSlip = String(payLines[selectedPayModeIdx]?.slipNo || '');
      let nextSlip = currentSlip;

      if (val === 'CLR') {
        nextSlip = '';
      } else if (val === 'DEL') {
        nextSlip = currentSlip.slice(0, -1);
      } else if (val === '+' || val === '-') {
        return;
      } else {
        nextSlip = (currentSlip + val).slice(0, 10);
      }

      setPayLines(prev => {
        const updated = [...prev];
        if (updated[selectedPayModeIdx]) {
          updated[selectedPayModeIdx] = {
            ...updated[selectedPayModeIdx],
            slipNo: nextSlip,
          };
        }
        return updated;
      });
      return;
    }

    const isFreshReplace = replaceOnNextKeyRef.current;
    let nextStr = activeInputString;

    if (val === 'CLR') {
      nextStr = '0';
      replaceOnNextKeyRef.current = false;
    } else if (val === 'DEL') {
      replaceOnNextKeyRef.current = false;
      nextStr = nextStr.length > 1 ? nextStr.slice(0, -1) : '0';
    } else if (val === '.') {
      replaceOnNextKeyRef.current = false;
      if (isFreshReplace) {
        nextStr = '0.';
      } else if (!nextStr.includes('.')) {
        nextStr = nextStr === '' || nextStr === '0' ? '0.' : nextStr + '.';
      }
    } else if (val === '00') {
      replaceOnNextKeyRef.current = false;
      if (isFreshReplace || nextStr === '0' || nextStr === '') {
        nextStr = '0';
      } else {
        const parts = nextStr.split('.');
        if (parts.length === 2) {
          if (parts[1].length >= 2) return;
          nextStr += parts[1].length === 1 ? '0' : '00';
        } else {
          nextStr += '00';
        }
      }
    } else if (val === '+' || val === '-') {
      replaceOnNextKeyRef.current = false;
      const delta = val === '+' ? 1 : -1;
      const curNum = parseFloat(nextStr) || 0;
      nextStr = Math.max(0, curNum + delta).toFixed(2);
    } else {
      // 0 - 9
      replaceOnNextKeyRef.current = false;
      if (isFreshReplace || nextStr === '0' || nextStr === '') {
        nextStr = val;
      } else {
        const parts = nextStr.split('.');
        if (parts.length === 2 && parts[1].length >= 2) {
          return;
        }
        nextStr += val;
      }
    }

    let numericVal = parseFloat(nextStr) || 0;

    // Strict Rule: Digital Paymodes cannot exceed bill total / balance (No change allowed for card/NETS/CDC)
    if (!isCashSelected && numericVal > maxAllowedForSelected) {
      numericVal = maxAllowedForSelected;
      nextStr = String(numericVal.toFixed(2));
    }

    setActiveInputString(nextStr);

    setPayLines(prev => {
      const updated = [...prev];
      if (updated[selectedPayModeIdx]) {
        updated[selectedPayModeIdx] = {
          ...updated[selectedPayModeIdx],
          amount: numericVal,
          userEdited: numericVal > 0,
        };
      }
      return updated;
    });
  };

  // Quick Amount Presets ($2, $5, $10, $50, $100)
  // - CASH: allows any denomination (change due allowed)
  // - Non-Cash: enabled up to maxAllowedForSelected for fast split-pay entry
  const handleQuickCash = (presetVal: number) => {
    const effectiveVal = !isCashSelected
      ? Math.min(presetVal, maxAllowedForSelected)
      : presetVal;
    if (!isCashSelected && presetVal > maxAllowedForSelected) return;

    setValidationError(null);
    setActiveField('amount');
    replaceOnNextKeyRef.current = true;
    setActiveInputString(String(effectiveVal.toFixed(2)));
    setPayLines(prev => {
      const updated = [...prev];
      if (updated[selectedPayModeIdx]) {
        updated[selectedPayModeIdx] = {
          ...updated[selectedPayModeIdx],
          amount: effectiveVal,
          userEdited: effectiveVal > 0,
        };
      }
      return updated;
    });
  };

  // Fetch open deposits from tblDepositHeaderCur (GET /api/cart/deposits)
  const openDepositDrawer = async () => {
    setValidationError(null);
    setDepositError(null);
    setShowDepositPanel(true);
    if (!backendUrl) {
      setDepositError('Backend URL is not configured.');
      return;
    }
    try {
      setDepositLoading(true);
      const res = await fetch(`${backendUrl}/api/cart/deposits`);
      const data = await res.json();
      if (res.ok && data.success) {
        setOpenDeposits(data.deposits || []);
      } else {
        setDepositError(data.message || 'Failed to load open deposits.');
      }
    } catch (err: any) {
      setDepositError(err.message || 'Failed to load open deposits.');
    } finally {
      setDepositLoading(false);
    }
  };

  // Final Checkout Save (F4 = Print, F5 = Without Print)
  const handleSave = async (shouldPrint: boolean) => {
    if (isSubmitting) return;
    if (!hasItems) {
      setValidationError('Add an item or load a deposit before saving.');
      return;
    }
    const missingApproval = payLines.find((line) => line.amount > 0 &&
      requiresExternalPaymentReference(line.payMode) && !line.slipNo?.trim());
    if (missingApproval) {
      setValidationError(`Confirm ${missingApproval.payMode} on the payment terminal and enter its approval reference.`);
      return;
    }

    // JAVITH 02-12-2026,SuMu: Kept standard full-bill validation for normal/deposit-conversion sales;
    // when Save as Deposit mode is active, allow partial advance deposit > $0 via sp_DepositPayModeDetail.
    if (isDepositMode) {
      if (activeDepositNo) {
        setValidationError('Complete or clear the loaded deposit before saving a new advance.');
        return;
      }
      if (appliedVoucherDiscounts.length || appliedMemberVouchers.length || payLines.some(p => p.amount > 0 && (p.isVoucher || p.isMember))) {
        setValidationError('Apply vouchers on the final invoice after recalling the deposit.');
        return;
      }
      if (totalPaid <= 0) {
        setValidationError('Deposit amount must be greater than $0.00.');
        return;
      }
      const hasCreditInDeposit = payLines.some(p => p.payMode.toUpperCase() === 'CREDIT' && Number(p.amount) > 0);
      if (hasCreditInDeposit) {
        setValidationError('CREDIT paymode cannot be used as an advance Deposit tender.');
        return;
      }
      if (!onSaveAsDeposit) {
        setValidationError('Deposit handler is not configured.');
        return;
      }
      try {
        setIsSubmitting(true);
        const activePayments: SplitPaymentLine[] = payLines
          .filter(p => Number(p.amount) > 0)
          .map(({ payMode, amount, slipNo }) => ({ payMode, amount, slipNo }));
        await onSaveAsDeposit(activePayments, totalPaid, changeDue);
      } catch (err: any) {
        setValidationError(err.message || 'Failed to save deposit.');
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    if (totalPaid < payableTotal) {
      setValidationError(`Payment Incomplete: $${balanceRemaining.toFixed(2)} remaining to complete bill.`);
      return;
    }

    // Safety check: Non-cash payments cannot create change due
    const nonCashPaid = payLines
      .filter(p => p.payMode.toUpperCase() !== 'CASH')
      .reduce((acc, curr) => acc + (Number(curr.amount) || 0), 0);

    if (nonCashPaid > payableTotal) {
      setValidationError(`Invalid Tender: Non-cash tender ($${nonCashPaid.toFixed(2)}) cannot exceed Net Total ($${payableTotal.toFixed(2)}). Change can only be given for Cash.`);
      return;
    }

    // Credit Sale check: If CREDIT mode has an amount > 0, customer cannot be CASH
    const creditTender = payLines
      .filter(p => p.payMode.toUpperCase() === 'CREDIT' && Number(p.amount) > 0)
      .reduce((acc, p) => acc + (Number(p.amount) || 0), 0);
    if (creditTender > 0) {
      if (!customerCode || customerCode.toUpperCase() === 'CASH') {
        setValidationError('Customer should be selected for Credit sale! Please attach a customer.');
        if (onRequestCustomerSelect) {
          onRequestCustomerSelect();
        }
        return;
      }
      if (availableCredit !== undefined && creditTender > Number(availableCredit)) {
        setValidationError(
          `Credit Limit Exceeded: Available credit ($${Number(availableCredit).toFixed(2)}) is less than Credit tender ($${creditTender.toFixed(2)}).`
        );
        return;
      }
    }

    setValidationError(null);

    try {
      setIsSubmitting(true);
      const activePayments: SplitPaymentLine[] = payLines
        .filter(p => Number(p.amount) > 0)
        .map(({ payMode, amount, slipNo }) => ({ payMode, amount, slipNo }));
      const hasVouchers = appliedVoucherDiscounts.length > 0 || appliedMemberVouchers.length > 0;
      const voucherPayload: VoucherRedemptionPayload | undefined = hasVouchers
        ? {
            voucherDiscounts: appliedVoucherDiscounts,
            memberVouchers: appliedMemberVouchers,
            appliedAsDiscount: nonPaymodeVoucherDiscount,
            discountRemarks:
              appliedMemberVouchers.length > 0
                ? 'Member Point Redemption'
                : 'Voucher Redemption',
          }
        : undefined;
      // Keep the modal checks and pass the actual payment amounts to the common checkout path.
      await onCompleteSale(activePayments, shouldPrint, voucherPayload);
    } catch (err: any) {
      console.error('POS Payment completion error:', err);
      setValidationError(err.message || 'Failed to complete sale. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const modalKeyActionsRef = useRef({ handleSave, handleKeypadPress, onClose, showVoucherPanel, setShowVoucherPanel, handleApplyVouchers });
  modalKeyActionsRef.current = { handleSave, handleKeypadPress, onClose, showVoucherPanel, setShowVoucherPanel, handleApplyVouchers };

  // Keyboard shortcut listener for F4, F5, Esc, and numeric keys on Web
  useEffect(() => {
    if (!visible) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const activeTag = (document.activeElement?.tagName || '').toLowerCase();
      const isTypingInInput = activeTag === 'input' || activeTag === 'textarea';

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (modalKeyActionsRef.current.showVoucherPanel) {
          modalKeyActionsRef.current.setShowVoucherPanel(false);
          return;
        }
        modalKeyActionsRef.current.onClose();
      } else if (modalKeyActionsRef.current.showVoucherPanel) {
        if (e.key === 'Enter' || e.key === 'F4') {
          e.preventDefault();
          e.stopPropagation();
          modalKeyActionsRef.current.handleApplyVouchers();
        }
        return;
      } else if (e.key === 'F4' || e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        if (isTypingInInput && typeof (document.activeElement as HTMLElement)?.blur === 'function') {
          (document.activeElement as HTMLElement).blur();
        }
        modalKeyActionsRef.current.handleSave(true);
      } else if (e.key === 'F5') {
        e.preventDefault();
        e.stopPropagation();
        modalKeyActionsRef.current.handleSave(false);
      } else if (isTypingInInput) {
        return;
      } else if (/^[0-9]$/.test(e.key)) {
        e.preventDefault();
        e.stopPropagation();
        modalKeyActionsRef.current.handleKeypadPress(e.key);
      } else if (e.key === '.') {
        e.preventDefault();
        e.stopPropagation();
        modalKeyActionsRef.current.handleKeypadPress('.');
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        e.stopPropagation();
        modalKeyActionsRef.current.handleKeypadPress('DEL');
      } else if (e.key === 'Delete') {
        e.preventDefault();
        e.stopPropagation();
        modalKeyActionsRef.current.handleKeypadPress('CLR');
      } else if (e.key === '+' || e.key === '-') {
        e.preventDefault();
        e.stopPropagation();
        modalKeyActionsRef.current.handleKeypadPress(e.key);
      }
    };

    if (Platform.OS === 'web') {
      window.addEventListener('keydown', handleKeyDown);
      return () => window.removeEventListener('keydown', handleKeyDown);
    }
  }, [visible]);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      onShow={() => {
        setTimeout(() => {
          amountInputRefs.current[0]?.focus();
        }, 80);
      }}
    >
      <View style={styles.modalBackdrop}>
        <View style={styles.paymentModalCard}>
          {/* Header Bar */}
          <View style={styles.headerBar}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <MaterialCommunityIcons name="point-of-sale" size={22} color="#FFFFFF" />
              <Text style={styles.headerTitle}>POS Payment & Checkout</Text>
              <View style={styles.billTotalBadge}>
                <Text style={styles.billTotalBadgeText}>BILL TOTAL: ${grandTotal.toFixed(2)}</Text>
              </View>
              {/* JAVITH 02-12-2026,SuMu, Bavani 02-12-2026,SuMu: Direct Voucher & Member Redemption launcher */}
              <TouchableOpacity
                style={styles.voucherHeaderBtn}
                onPress={() =>
                  openVoucherRedemptionModal(
                    memberCode && memberCode.toUpperCase() !== 'CASH' ? 'member' : 'regular'
                  )
                }
                activeOpacity={0.8}
              >
                <MaterialCommunityIcons name="ticket-percent-outline" size={16} color="#7A0C2E" />
                <Text style={styles.voucherHeaderBtnText}>
                  {appliedRegVoucherTotal + appliedMemVoucherTotal > 0
                    ? `Vouchers (-$${(appliedRegVoucherTotal + appliedMemVoucherTotal).toFixed(2)})`
                    : 'Vouchers / Points'}
                </Text>
              </TouchableOpacity>
              {/* JAVITH 02-12-2026,SuMu: Deposit Mode / Open Deposit Picker launcher */}
              <TouchableOpacity
                style={[styles.depositHeaderBtn, isDepositMode && styles.depositHeaderBtnActive]}
                onPress={openDepositDrawer}
                activeOpacity={0.8}
              >
                <MaterialCommunityIcons
                  name="cash-plus"
                  size={16}
                  color={isDepositMode ? '#FFFFFF' : '#0369A1'}
                />
                <Text style={[styles.depositHeaderBtnText, isDepositMode && { color: '#FFFFFF' }]}>
                  {isDepositMode
                    ? 'DEPOSIT MODE'
                    : activeDepositNo
                      ? `Deposit ${activeDepositNo}`
                      : 'Deposit'}
                </Text>
              </TouchableOpacity>
            </View>
            <TouchableOpacity onPress={onClose} style={styles.closeBtn} activeOpacity={0.7}>
              <MaterialCommunityIcons name="close" size={22} color="#FFFFFF" />
            </TouchableOpacity>
          </View>

          {/* Main 2-Column Split Content */}
          <View style={styles.bodySplit}>
            {/* Left Column: Paymode Breakdown Table */}
            <View style={styles.leftCol}>
              <View style={styles.tableHeaderRow}>
                <Text style={[styles.colHeader, { flex: 1.6 }]}>Paymode</Text>
                <Text style={[styles.colHeader, { flex: 1.15, textAlign: 'right' }]}>Amount ($)</Text>
                <Text style={[styles.colHeader, { width: 78, textAlign: 'center' }]}>Slip / Ref</Text>
              </View>

              <ScrollView style={styles.tableScrollView} showsVerticalScrollIndicator={true}>
                {payLines.map((line, idx) => {
                  const isSelected = selectedPayModeIdx === idx;
                  const isCash = line.payMode.toUpperCase() === 'CASH';

                  return (
                    <View
                      key={line.payMode || idx}
                      style={[
                        styles.tableDataRow,
                        isSelected && styles.tableDataRowSelected,
                      ]}
                    >
                      {/* Paymode Name & Tendered Amount */}
                      <TouchableOpacity
                        style={{ flex: 2.75, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 8 }}
                        onPress={() => handleSelectPaymodeRow(idx, 'amount')}
                        activeOpacity={0.8}
                      >
                        <View style={{ flex: 1.6, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                          <MaterialCommunityIcons
                            name={
                              isCash
                                ? 'cash'
                                : line.payMode.includes('NETS')
                                ? 'credit-card-outline'
                                : line.payMode.includes('PAYNOW') || line.payMode.includes('QR')
                                ? 'qrcode-scan'
                                : 'credit-card'
                            }
                            size={22}
                            color={isSelected ? '#7A0C2E' : '#475569'}
                          />
                          <View style={{ flex: 1, minWidth: 0 }}>
                            <Text
                              style={[
                                styles.payModeText,
                                isSelected && { color: '#7A0C2E', fontWeight: '800' },
                              ]}
                              numberOfLines={1}
                            >
                              {line.payMode}
                            </Text>
                            {!isCash && (
                              <Text style={styles.payModeHint}>Exact tender only</Text>
                            )}
                          </View>
                        </View>

                        <View style={{ flex: 1.15, minWidth: 72, alignItems: 'flex-end' }}>
                          <TextInput
                            ref={(el) => {
                              amountInputRefs.current[idx] = el;
                            }}
                            style={[
                              styles.amountText,
                              isSelected && styles.amountTextSelected,
                              line.amount > 0 && { color: '#15803D' },
                              { textAlign: 'right', minWidth: 70, paddingVertical: 0 },
                            ]}
                            value={Number(line.amount || 0).toFixed(2)}
                            keyboardType="decimal-pad"
                            selectTextOnFocus
                            returnKeyType="done"
                            onSubmitEditing={() => handleSave(true)}
                            onFocus={() => handleSelectPaymodeRow(idx, 'amount')}
                            onKeyPress={(e: any) => {
                              const key = e?.nativeEvent?.key || e?.key;
                              if (key === 'ArrowDown') {
                                e?.preventDefault?.();
                                const nextIdx = Math.min(payLines.length - 1, idx + 1);
                                handleSelectPaymodeRow(nextIdx, 'amount');
                                setTimeout(() => amountInputRefs.current[nextIdx]?.focus(), 10);
                              } else if (key === 'ArrowUp') {
                                e?.preventDefault?.();
                                const prevIdx = Math.max(0, idx - 1);
                                handleSelectPaymodeRow(prevIdx, 'amount');
                                setTimeout(() => amountInputRefs.current[prevIdx]?.focus(), 10);
                              }
                            }}
                            onChangeText={(txt) => {
                              const val = parseFloat(txt);
                              if (!isNaN(val) && val >= 0) {
                                setPayLines((prev) =>
                                  prev.map((l, i) => (i === idx ? { ...l, amount: val } : l)),
                                );
                              }
                            }}
                          />
                        </View>
                      </TouchableOpacity>

                      {/* Slip / Ref (VB.NET CSlipNo: ReadOnly for CASH, editable up to 10 chars for non-cash) */}
                      <View style={{ width: 78, alignItems: 'center', justifyContent: 'center' }}>
                        {isCash ? (
                          <TouchableOpacity
                            style={{ width: '100%', alignItems: 'center', paddingVertical: 6 }}
                            onPress={() => handleSelectPaymodeRow(idx, 'amount')}
                            activeOpacity={0.8}
                          >
                            <Text style={styles.slipText}>—</Text>
                          </TouchableOpacity>
                        ) : (
                          <TextInput
                            ref={(el) => {
                              slipInputRefs.current[idx] = el;
                            }}
                            style={[
                              styles.slipInput,
                              isSelected && styles.slipInputSelected,
                              isSelected && activeField === 'slip' && styles.slipInputActive,
                            ]}
                            value={line.slipNo || ''}
                            placeholder="Ref #"
                            placeholderTextColor="#94A3B8"
                            maxLength={10}
                            onFocus={() => handleSelectPaymodeRow(idx, 'slip')}
                            onPressIn={() => handleSelectPaymodeRow(idx, 'slip')}
                            onChangeText={(txt) => {
                              setPayLines(prev => {
                                const updated = [...prev];
                                if (updated[idx]) {
                                  updated[idx] = { ...updated[idx], slipNo: txt };
                                }
                                return updated;
                              });
                            }}
                            selectTextOnFocus
                            autoCapitalize="characters"
                          />
                        )}
                      </View>
                    </View>
                  );
                })}
              </ScrollView>
            </View>

            {/* Right Column: Status Panels, Cash Presets, and Modern POS Numpad */}
            <View style={styles.rightCol}>
              {/* 3 Status Panels (Total, Paid, Balance) */}
              <View style={styles.statusBoxesRow}>
                {/* 1. Total */}
                <View style={[styles.statusBox, styles.statusBoxTotal]}>
                  <Text style={styles.statusBoxLabelTotal}>
                    {isDepositMode
                      ? 'DEPOSIT MODE'
                      : depositAlreadyPaid > 0 || nonPaymodeVoucherDiscount > 0
                        ? 'NET PAYABLE'
                        : 'TOTAL'}
                  </Text>
                  <Text style={styles.statusBoxValueTotal}>${payableTotal.toFixed(2)}</Text>
                </View>

                {/* 2. Paid */}
                <View style={[styles.statusBox, styles.statusBoxPaid]}>
                  <Text style={styles.statusBoxLabelPaid}>PAID</Text>
                  <Text style={styles.statusBoxValuePaid}>${totalPaid.toFixed(2)}</Text>
                </View>

                {/* 3. Balance / Change Due */}
                <View
                  style={[
                    styles.statusBox,
                    balanceRemaining > 0 ? styles.statusBoxBalanceDue : styles.statusBoxChangeDue,
                  ]}
                >
                  <Text
                    style={balanceRemaining > 0 ? styles.statusBoxLabelBalance : styles.statusBoxLabelChange}
                  >
                    {balanceRemaining > 0 ? 'BALANCE' : 'CHANGE DUE'}
                  </Text>
                  <Text
                    style={balanceRemaining > 0 ? styles.statusBoxValueBalance : styles.statusBoxValueChange}
                  >
                    {balanceRemaining > 0 ? `-$${balanceRemaining.toFixed(2)}` : `$${changeDue.toFixed(2)}`}
                  </Text>
                </View>
              </View>

              {/* Validation Warning Alert Banner (High-visibility, non-blocking) */}
              {validationError ? (
                <View style={styles.validationErrorBanner}>
                  <MaterialCommunityIcons name="alert-circle" size={18} color="#DC2626" />
                  <Text style={styles.validationErrorText}>{validationError}</Text>
                </View>
              ) : (
                /* Mode indicator banner */
                <View style={[styles.modeIndicatorBar, !isCashSelected && styles.modeIndicatorBarNonCash]}>
                  <MaterialCommunityIcons
                    name={isCashSelected ? "cash" : "information-outline"}
                    size={16}
                    color={isCashSelected ? "#15803D" : "#7A0C2E"}
                  />
                  <Text style={[styles.modeIndicatorText, !isCashSelected && { color: "#7A0C2E" }]}>
                    {isCashSelected
                      ? "Tendering in CASH: Change due allowed, quick presets & Enter(F4) enabled."
                      : activeField === 'slip'
                      ? `Entering Slip / Ref No for ${currentSelectedMode} (use keypad or keyboard, max 10 chars). Tap amount to edit $.`
                      : `Tendering in ${currentSelectedMode}: Max $${maxAllowedForSelected.toFixed(2)} (Quick presets available up to cap, press Enter/F4 to save).`}
                  </Text>
                </View>
              )}

              {/* Controls Row: Quick Cash Presets and Modern POS Keypad */}
              <View style={styles.controlsRow}>
                {/* Left Stack: Quick Amount Denomination Buttons */}
                <View style={styles.presetsStack}>
                  {[2.0, 5.0, 10.0, 50.0, 100.0].map((preset) => {
                    const isPresetDisabled = !isCashSelected && preset > maxAllowedForSelected;
                    return (
                      <TouchableOpacity
                        key={preset}
                        style={[
                          styles.presetCashBtn,
                          isPresetDisabled && styles.presetCashBtnDisabled,
                        ]}
                        onPress={() => handleQuickCash(preset)}
                        disabled={isPresetDisabled}
                        activeOpacity={0.7}
                      >
                        <Text
                          style={[
                            styles.presetCashText,
                            isPresetDisabled && styles.presetCashTextDisabled,
                          ]}
                        >
                          ${preset.toFixed(2)}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>

                {/* Right Stack: Modern POS Theme 4x4 Keypad */}
                <View style={styles.numpadStack}>
                  {/* JAVITH 04-12-2026,SuMu: Updated 4x4 numpad layout (+ top, - below, Backspace on Row 3, .,0,00,CLR on Row 4) */}
                  {/* Row 1: 7, 8, 9, + */}
                  <View style={styles.numpadRow}>
                    <TouchableOpacity style={styles.numKey} onPress={() => handleKeypadPress('7')} activeOpacity={0.7}>
                      <Text style={styles.numKeyText}>7</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.numKey} onPress={() => handleKeypadPress('8')} activeOpacity={0.7}>
                      <Text style={styles.numKeyText}>8</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.numKey} onPress={() => handleKeypadPress('9')} activeOpacity={0.7}>
                      <Text style={styles.numKeyText}>9</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={[styles.numKey, styles.numKeySpecial]} onPress={() => handleKeypadPress('+')} activeOpacity={0.7}>
                      <Text style={styles.numKeySpecialText}>+</Text>
                    </TouchableOpacity>
                  </View>

                  {/* Row 2: 4, 5, 6, - */}
                  <View style={styles.numpadRow}>
                    <TouchableOpacity style={styles.numKey} onPress={() => handleKeypadPress('4')} activeOpacity={0.7}>
                      <Text style={styles.numKeyText}>4</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.numKey} onPress={() => handleKeypadPress('5')} activeOpacity={0.7}>
                      <Text style={styles.numKeyText}>5</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.numKey} onPress={() => handleKeypadPress('6')} activeOpacity={0.7}>
                      <Text style={styles.numKeyText}>6</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={[styles.numKey, styles.numKeySpecial]} onPress={() => handleKeypadPress('-')} activeOpacity={0.7}>
                      <Text style={styles.numKeySpecialText}>-</Text>
                    </TouchableOpacity>
                  </View>

                  {/* Row 3: 1, 2, 3, DEL (Backspace) */}
                  <View style={styles.numpadRow}>
                    <TouchableOpacity style={styles.numKey} onPress={() => handleKeypadPress('1')} activeOpacity={0.7}>
                      <Text style={styles.numKeyText}>1</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.numKey} onPress={() => handleKeypadPress('2')} activeOpacity={0.7}>
                      <Text style={styles.numKeyText}>2</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.numKey} onPress={() => handleKeypadPress('3')} activeOpacity={0.7}>
                      <Text style={styles.numKeyText}>3</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={[styles.numKey, styles.numKeyDelete]} onPress={() => handleKeypadPress('DEL')} activeOpacity={0.7}>
                      <MaterialCommunityIcons name="backspace-outline" size={20} color="#DC2626" />
                    </TouchableOpacity>
                  </View>

                  {/* Row 4: ., 0, 00, CLR */}
                  <View style={styles.numpadRow}>
                    <TouchableOpacity style={styles.numKey} onPress={() => handleKeypadPress('.')} activeOpacity={0.7}>
                      <Text style={styles.numKeyText}>.</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.numKey} onPress={() => handleKeypadPress('0')} activeOpacity={0.7}>
                      <Text style={styles.numKeyText}>0</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.numKey} onPress={() => handleKeypadPress('00')} activeOpacity={0.7}>
                      <Text style={styles.numKeyText}>00</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={[styles.numKey, styles.numKeyClear]} onPress={() => handleKeypadPress('CLR')} activeOpacity={0.7}>
                      <Text style={styles.numKeyClearText}>CLR</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              </View>
            </View>
          </View>

          {/* JAVITH 04-12-2026,SuMu: Moved Save/Cancel footer below bodySplit so action buttons span full modal width */}
          <View style={styles.actionsFooter}>
            <TouchableOpacity
              style={[styles.actionBtn, styles.saveWithPrintBtn, isSubmitting && styles.btnDisabled]}
              onPress={() => handleSave(true)}
              disabled={isSubmitting}
              activeOpacity={0.8}
            >
              {isSubmitting ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : (
                <>
                  <MaterialCommunityIcons name="printer-check" size={20} color="#FFFFFF" />
                  <Text style={styles.actionBtnText}>Save (F4)</Text>
                </>
              )}
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.actionBtn, styles.saveNoPrintBtn, isSubmitting && styles.btnDisabled]}
              onPress={() => handleSave(false)}
              disabled={isSubmitting}
              activeOpacity={0.8}
            >
              <MaterialCommunityIcons name="content-save-check" size={20} color="#FFFFFF" />
              <Text style={styles.actionBtnText}>Save Without Print (F5)</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.actionBtn, styles.cancelBtn]}
              onPress={onClose}
              activeOpacity={0.8}
            >
              <MaterialCommunityIcons name="close-circle" size={18} color="#FFFFFF" />
              <Text style={styles.actionBtnText}>Cancel (Esc)</Text>
            </TouchableOpacity>
          </View>

          {/* JAVITH 02-12-2026,SuMu, Bavani 02-12-2026,SuMu: Voucher & Member Point Redemption Panel (frmPayingMode.vb / frmVoucher.vb parity) */}
          {showVoucherPanel ? (
            <View style={styles.voucherOverlay}>
              <View style={styles.voucherCard}>
                <View style={styles.voucherHeader}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <MaterialCommunityIcons name="ticket-confirmation-outline" size={20} color="#FFFFFF" />
                    <Text style={styles.voucherTitle}>Voucher & Point Redemption</Text>
                  </View>
                  <TouchableOpacity onPress={() => setShowVoucherPanel(false)} style={{ padding: 4 }}>
                    <MaterialCommunityIcons name="close" size={20} color="#FFFFFF" />
                  </TouchableOpacity>
                </View>

                <View style={styles.voucherTabsRow}>
                  <TouchableOpacity
                    style={[styles.voucherTabBtn, voucherTab === 'regular' && styles.voucherTabBtnActive]}
                    onPress={() => {
                      setVoucherError(null);
                      setVoucherTab('regular');
                    }}
                  >
                    <Text style={[styles.voucherTabText, voucherTab === 'regular' && styles.voucherTabTextActive]}>
                      Discount Vouchers ({regularVoucherRows.length})
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.voucherTabBtn, voucherTab === 'member' && styles.voucherTabBtnActive]}
                    onPress={() => {
                      setVoucherError(null);
                      setVoucherTab('member');
                    }}
                  >
                    <Text style={[styles.voucherTabText, voucherTab === 'member' && styles.voucherTabTextActive]}>
                      Member Point Vouchers ({memberVoucherRows.length})
                    </Text>
                  </TouchableOpacity>
                </View>

                {voucherTab === 'member' ? (
                  <View style={styles.memberPointsBanner}>
                    <Text style={styles.memberPointsBannerText}>
                      {memberCode && memberCode.toUpperCase() !== 'CASH'
                        ? `Member: ${memberName || memberCode} (${memberCode})  |  Available Pts: ${Number(memberPoints || 0).toFixed(0)}  |  Using: ${memberVoucherRows.reduce((s, r) => s + r.usagePoints, 0).toFixed(0)} pts`
                        : 'Attach a Member on the billing screen to redeem Member Point Vouchers.'}
                    </Text>
                  </View>
                ) : null}

                {voucherError ? (
                  <View style={styles.voucherErrBox}>
                    <MaterialCommunityIcons name="alert-circle" size={16} color="#DC2626" />
                    <Text style={styles.voucherErrText}>{voucherError}</Text>
                  </View>
                ) : null}

                {voucherLoading ? (
                  <View style={styles.voucherCenterBox}>
                    <ActivityIndicator size="large" color="#7A0C2E" />
                    <Text style={styles.voucherEmptyText}>Loading voucher list...</Text>
                  </View>
                ) : voucherTab === 'regular' ? (
                  regularVoucherRows.length === 0 ? (
                    <View style={styles.voucherCenterBox}>
                      <MaterialCommunityIcons name="ticket-outline" size={34} color="#94A3B8" />
                      <Text style={styles.voucherEmptyText}>No discount vouchers configured in tblMaVoucherDiscountMaster.</Text>
                    </View>
                  ) : (
                    <ScrollView style={styles.voucherListScroll}>
                      {regularVoucherRows.map((row, idx) => (
                        <View key={`${row.voucherCode}_${idx}`} style={styles.voucherRow}>
                          <View style={{ flex: 1.5 }}>
                            <Text style={styles.voucherCodeText}>{row.voucherCode}</Text>
                            <Text style={styles.voucherSubText}>Value: ${row.voucherAmount.toFixed(2)}</Text>
                          </View>
                          <View style={styles.qtyStepper}>
                            <TouchableOpacity style={styles.qtyStepBtn} onPress={() => updateVoucherRowQty('regular', idx, -1)}>
                              <Text style={styles.qtyStepText}>-</Text>
                            </TouchableOpacity>
                            <Text style={styles.qtyStepVal}>{row.denomination}</Text>
                            <TouchableOpacity style={styles.qtyStepBtn} onPress={() => updateVoucherRowQty('regular', idx, 1)}>
                              <Text style={styles.qtyStepText}>+</Text>
                            </TouchableOpacity>
                          </View>
                          <Text style={styles.voucherLineTot}>${row.voucherTotal.toFixed(2)}</Text>
                        </View>
                      ))}
                    </ScrollView>
                  )
                ) : memberVoucherRows.length === 0 ? (
                  <View style={styles.voucherCenterBox}>
                    <MaterialCommunityIcons name="star-circle-outline" size={34} color="#94A3B8" />
                    <Text style={styles.voucherEmptyText}>
                      {memberCode && memberCode.toUpperCase() !== 'CASH'
                        ? 'No eligible member vouchers available for current points.'
                        : 'Select a Member before opening Member Point Vouchers.'}
                    </Text>
                  </View>
                ) : (
                  <ScrollView style={styles.voucherListScroll}>
                    {memberVoucherRows.map((row, idx) => (
                      <View key={`${row.voucherCode}_${idx}`} style={styles.voucherRow}>
                        <View style={{ flex: 1.5 }}>
                          <Text style={styles.voucherCodeText}>{row.voucherCode}</Text>
                          <Text style={styles.voucherSubText}>
                            ${row.voucherAmount.toFixed(2)}  •  {row.rpUsage} pts/voucher
                          </Text>
                        </View>
                        <View style={styles.qtyStepper}>
                          <TouchableOpacity style={styles.qtyStepBtn} onPress={() => updateVoucherRowQty('member', idx, -1)}>
                            <Text style={styles.qtyStepText}>-</Text>
                          </TouchableOpacity>
                          <Text style={styles.qtyStepVal}>{row.denomination}</Text>
                          <TouchableOpacity style={styles.qtyStepBtn} onPress={() => updateVoucherRowQty('member', idx, 1)}>
                            <Text style={styles.qtyStepText}>+</Text>
                          </TouchableOpacity>
                        </View>
                        <View style={{ width: 92, alignItems: 'flex-end' }}>
                          <Text style={styles.voucherLineTot}>${row.voucherTotal.toFixed(2)}</Text>
                          <Text style={styles.voucherSubText}>{row.usagePoints} pts</Text>
                        </View>
                      </View>
                    ))}
                  </ScrollView>
                )}

                <View style={styles.voucherFooter}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.voucherSummaryText}>
                      Total Voucher: $
                      {(
                        regularVoucherRows.reduce((s, r) => s + r.voucherTotal, 0) +
                        memberVoucherRows.reduce((s, r) => s + r.voucherTotal, 0)
                      ).toFixed(2)}
                    </Text>
                  </View>
                  <TouchableOpacity style={styles.voucherClearBtn} onPress={handleClearVouchers}>
                    <Text style={styles.voucherClearBtnText}>Clear</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.voucherApplyBtn} onPress={handleApplyVouchers}>
                    <Text style={styles.voucherApplyBtnText}>Apply Vouchers</Text>
                  </TouchableOpacity>
                </View>
              </View>
            </View>
          ) : null}

          {/* JAVITH 02-12-2026,SuMu: Deposit Mode & Open Deposits Picker (sp_DepositPayModeDetail / Sp_POS_PaymentByDeposit) */}
          {showDepositPanel ? (
            <View style={styles.voucherOverlay}>
              <View style={styles.voucherCard}>
                <View style={styles.voucherHeader}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <MaterialCommunityIcons name="cash-plus" size={20} color="#FFFFFF" />
                    <Text style={styles.voucherTitle}>Deposit Management</Text>
                  </View>
                  <TouchableOpacity onPress={() => setShowDepositPanel(false)} style={{ padding: 4 }}>
                    <MaterialCommunityIcons name="close" size={20} color="#FFFFFF" />
                  </TouchableOpacity>
                </View>

                <View style={styles.memberPointsBanner}>
                  <Text style={styles.memberPointsBannerText}>
                    {activeDepositNo
                      ? `Converting Deposit ${activeDepositNo} (Already Paid: $${depositAlreadyPaid.toFixed(2)}). Complete payment to generate Invoice.`
                      : 'Choose "Save as Deposit" to record an advance/partial payment, or load an open Deposit below.'}
                  </Text>
                </View>

                {!activeDepositNo && onSaveAsDeposit ? (
                  <View style={{ padding: 12, borderBottomWidth: 1, borderBottomColor: '#E2E8F0', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.voucherCodeText}>Save Current Cart as Deposit</Text>
                      <Text style={styles.voucherSubText}>
                        Records payment into tblPaymodeDepositCur (partial or full deposit).
                      </Text>
                    </View>
                    <TouchableOpacity
                      style={[styles.voucherApplyBtn, isDepositMode && { backgroundColor: '#7A0C2E' }]}
                      onPress={() => {
                        setIsDepositMode(prev => !prev);
                        setShowDepositPanel(false);
                      }}
                    >
                      <Text style={styles.voucherApplyBtnText}>
                        {isDepositMode ? 'Exit Deposit Mode' : 'Enable Deposit Mode'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                ) : null}

                {depositError ? (
                  <View style={styles.voucherErrBox}>
                    <MaterialCommunityIcons name="alert-circle" size={16} color="#DC2626" />
                    <Text style={styles.voucherErrText}>{depositError}</Text>
                  </View>
                ) : null}

                {depositLoading ? (
                  <View style={styles.voucherCenterBox}>
                    <ActivityIndicator size="large" color="#7A0C2E" />
                    <Text style={styles.voucherEmptyText}>Loading open deposits...</Text>
                  </View>
                ) : openDeposits.length === 0 ? (
                  <View style={styles.voucherCenterBox}>
                    <MaterialCommunityIcons name="file-document-outline" size={34} color="#94A3B8" />
                    <Text style={styles.voucherEmptyText}>No open deposits found in tblDepositHeaderCur.</Text>
                  </View>
                ) : (
                  <ScrollView style={styles.voucherListScroll}>
                    {openDeposits.map((dep: any) => (
                      <View key={dep.DepositNo} style={styles.voucherRow}>
                        <View style={{ flex: 1.6 }}>
                          <Text style={styles.voucherCodeText}>{dep.DepositNo}</Text>
                          <Text style={styles.voucherSubText}>
                            {dep.CustomerName || dep.CustomerCode || 'CASH'} • Total: ${Number(dep.NetTotal || 0).toFixed(2)} • Paid: ${Number(dep.DepositPaidAmount || 0).toFixed(2)}
                          </Text>
                        </View>
                        {onLoadDeposit ? (
                          <TouchableOpacity
                            style={styles.voucherApplyBtn}
                            onPress={async () => {
                              try {
                                await onLoadDeposit(dep.DepositNo);
                                setShowDepositPanel(false);
                              } catch (error) {
                                setDepositError(error instanceof Error ? error.message : 'Could not load the deposit.');
                              }
                            }}
                          >
                            <Text style={styles.voucherApplyBtnText}>Load Deposit</Text>
                          </TouchableOpacity>
                        ) : null}
                        {onPrintDeposit && (
                          <TouchableOpacity style={styles.voucherClearBtn} onPress={() => {
                            void onPrintDeposit(dep.DepositNo).catch((error) => setDepositError(error.message));
                          }}>
                            <Text style={styles.voucherClearBtnText}>Reprint</Text>
                          </TouchableOpacity>
                        )}
                        {onCancelDeposit && (
                          <TouchableOpacity style={styles.voucherClearBtn} onPress={() => {
                            setShowDepositPanel(false);
                            onCancelDeposit(dep.DepositNo);
                          }}>
                            <Text style={styles.voucherClearBtnText}>Cancel Deposit</Text>
                          </TouchableOpacity>
                        )}
                      </View>
                    ))}
                  </ScrollView>
                )}

                <View style={styles.voucherFooter}>
                  <View style={{ flex: 1 }} />
                  <TouchableOpacity style={styles.voucherClearBtn} onPress={() => setShowDepositPanel(false)}>
                    <Text style={styles.voucherClearBtnText}>Close</Text>
                  </TouchableOpacity>
                </View>
              </View>
            </View>
          ) : null}
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.70)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 10,
  },
  // JAVITH 04-12-2026,SuMu: Scaled up payment modal width/height for better touch ergonomics on POS terminals
  paymentModalCard: {
    width: '96%',
    maxWidth: 1180,
    minHeight: '84%',
    maxHeight: '95%',
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.25,
    shadowRadius: 24,
    elevation: 24,
    display: 'flex',
    flexDirection: 'column',
  },
  headerBar: {
    height: 54,
    backgroundColor: '#7A0C2E',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
  },
  headerTitle: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  billTotalBadge: {
    backgroundColor: 'rgba(255, 255, 255, 0.18)',
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 16,
    marginLeft: 6,
  },
  billTotalBadgeText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  closeBtn: {
    padding: 6,
    borderRadius: 6,
  },
  bodySplit: {
    flex: 1,
    minHeight: 0,
    flexDirection: 'row',
    padding: 12,
    gap: 12,
    backgroundColor: '#F8FAFC',
  },

  // Left Column (Paymode Table)
  leftCol: {
    flex: 1.05,
    backgroundColor: '#FFFFFF',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    overflow: 'hidden',
    display: 'flex',
    flexDirection: 'column',
  },
  tableHeaderRow: {
    flexDirection: 'row',
    height: 38,
    backgroundColor: '#F1F5F9',
    borderBottomWidth: 1,
    borderColor: '#CBD5E1',
    paddingHorizontal: 14,
    gap: 8,
    alignItems: 'center',
  },
  colHeader: {
    fontSize: 12,
    fontWeight: '800',
    color: '#334155',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  tableScrollView: {
    flex: 1,
  },
  tableDataRow: {
    flexDirection: 'row',
    height: 60,
    paddingHorizontal: 14,
    gap: 8,
    alignItems: 'center',
    borderBottomWidth: 1,
    borderColor: '#F1F5F9',
  },
  tableDataRowSelected: {
    backgroundColor: '#FDF2F4',
    borderLeftWidth: 4,
    borderLeftColor: '#7A0C2E',
  },
  payModeText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#1E293B',
  },
  payModeHint: {
    fontSize: 10,
    color: '#94A3B8',
    fontWeight: '600',
  },
  amountText: {
    fontSize: 15,
    fontWeight: '800',
    color: '#334155',
    ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as any) : {}),
  },
  amountTextSelected: {
    color: '#7A0C2E',
  },
  slipText: {
    fontSize: 12,
    color: '#64748B',
    fontWeight: '600',
  },
  slipInput: {
    width: 74,
    minWidth: 0,
    height: 30,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 6,
    paddingHorizontal: 6,
    fontSize: 11.5,
    fontWeight: '700',
    color: '#1E293B',
    textAlign: 'center',
    outlineStyle: 'none' as any,
  },
  slipInputSelected: {
    backgroundColor: '#FFFFFF',
    borderColor: '#7A0C2E',
  },
  slipInputActive: {
    borderWidth: 2,
    borderColor: '#7A0C2E',
    backgroundColor: '#FFF1F2',
  },

  // Right Column
  rightCol: {
    flex: 1.35,
    display: 'flex',
    flexDirection: 'column',
    gap: 10,
  },

  // Status Boxes (Total, Paid, Balance)
  statusBoxesRow: {
    flexDirection: 'row',
    gap: 10,
  },
  statusBox: {
    flex: 1,
    height: 64,
    borderRadius: 8,
    paddingVertical: 6,
    paddingHorizontal: 10,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
  },
  statusBoxTotal: {
    backgroundColor: '#ECFDF5',
    borderColor: '#10B981',
  },
  statusBoxLabelTotal: {
    fontSize: 11,
    fontWeight: '800',
    color: '#065F46',
    letterSpacing: 0.5,
    marginBottom: 2,
  },
  statusBoxValueTotal: {
    fontSize: 20,
    fontWeight: '900',
    color: '#047857',
  },

  statusBoxPaid: {
    backgroundColor: '#FEFCE8',
    borderColor: '#FACC15',
  },
  statusBoxLabelPaid: {
    fontSize: 11,
    fontWeight: '800',
    color: '#854D0E',
    letterSpacing: 0.5,
    marginBottom: 2,
  },
  statusBoxValuePaid: {
    fontSize: 20,
    fontWeight: '900',
    color: '#A16207',
  },

  statusBoxBalanceDue: {
    backgroundColor: '#FEF2F2',
    borderColor: '#F87171',
  },
  statusBoxLabelBalance: {
    fontSize: 11,
    fontWeight: '800',
    color: '#991B1B',
    letterSpacing: 0.5,
    marginBottom: 2,
  },
  statusBoxValueBalance: {
    fontSize: 20,
    fontWeight: '900',
    color: '#DC2626',
  },

  statusBoxChangeDue: {
    backgroundColor: '#F0FDF4',
    borderColor: '#4ADE80',
  },
  statusBoxLabelChange: {
    fontSize: 11,
    fontWeight: '800',
    color: '#166534',
    letterSpacing: 0.5,
    marginBottom: 2,
  },
  statusBoxValueChange: {
    fontSize: 20,
    fontWeight: '900',
    color: '#15803D',
  },

  // Mode Indicator Bar
  modeIndicatorBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    backgroundColor: '#F0FDF4',
    borderWidth: 1,
    borderColor: '#BBF7D0',
  },
  modeIndicatorBarNonCash: {
    backgroundColor: '#FFF1F2',
    borderColor: '#FECDD3',
  },
  modeIndicatorText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#15803D',
    flex: 1,
  },

  // High-Visibility Inline Validation Warning Banner
  validationErrorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 6,
    backgroundColor: '#FEF2F2',
    borderWidth: 1.5,
    borderColor: '#EF4444',
  },
  validationErrorText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#B91C1C',
    flex: 1,
  },

  // Controls Row: Quick Cash Presets + Modern 4x4 Keypad
  controlsRow: {
    flex: 1,
    minHeight: 190,
    flexDirection: 'row',
    gap: 8,
  },
  presetsStack: {
    width: '24%',
    minWidth: 88,
    maxWidth: 124,
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    justifyContent: 'space-between',
  },
  presetCashBtn: {
    flex: 1,
    backgroundColor: '#FEF3C7',
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#FCD34D',
    justifyContent: 'center',
    alignItems: 'center',
    elevation: 1,
  },
  presetCashBtnDisabled: {
    backgroundColor: '#F1F5F9',
    borderColor: '#E2E8F0',
    opacity: 0.5,
  },
  presetCashText: {
    fontSize: 16,
    fontWeight: '800',
    color: '#78350F',
  },
  presetCashTextDisabled: {
    color: '#94A3B8',
  },

  // Modern POS 4x4 Keypad Stack
  numpadStack: {
    flex: 1,
    backgroundColor: '#FFFFFF',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    padding: 6,
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    justifyContent: 'space-between',
  },
  numpadRow: {
    flex: 1,
    flexDirection: 'row',
    gap: 6,
  },
  numKey: {
    flex: 1,
    backgroundColor: '#FFFFFF',
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    justifyContent: 'center',
    alignItems: 'center',
  },
  numKeyText: {
    fontSize: 21,
    fontWeight: '800',
    color: '#0F172A',
  },
  numKeySpecial: {
    backgroundColor: '#F1F5F9',
  },
  numKeySpecialText: {
    fontSize: 22,
    fontWeight: '800',
    color: '#334155',
  },
  numKeyDelete: {
    backgroundColor: '#FEF2F2',
    borderColor: '#FECACA',
  },
  numKeyClear: {
    backgroundColor: '#FEF2F2',
    borderColor: '#FECACA',
  },
  numKeyClearText: {
    fontSize: 15,
    fontWeight: '800',
    color: '#DC2626',
  },

  // JAVITH 04-12-2026,SuMu: Compact right-aligned footer bar for Save/Cancel buttons
  actionsFooter: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: '#FFFFFF',
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
  },
  actionBtn: {
    borderRadius: 8,
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 6,
    height: 44,
    paddingHorizontal: 20,
    minWidth: 150,
  },
  saveWithPrintBtn: {
    backgroundColor: '#15803D',
  },
  saveNoPrintBtn: {
    backgroundColor: '#0369A1',
  },
  cancelBtn: {
    // JAVITH 04-12-2026,SuMu: Changed Cancel button color to red (#DC2626) for clear visual distinction
    backgroundColor: '#DC2626',
  },
  actionBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '800',
    letterSpacing: 0.3,
  },
  btnDisabled: {
    opacity: 0.6,
  },
  voucherHeaderBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#FEF3C7',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
  },
  voucherHeaderBtnText: {
    color: '#7A0C2E',
    fontSize: 12,
    fontWeight: '800',
  },
  voucherOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
    zIndex: 50,
  },
  voucherCard: {
    width: '100%',
    maxWidth: 640,
    maxHeight: '90%',
    backgroundColor: '#FFFFFF',
    borderRadius: 10,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  voucherHeader: {
    backgroundColor: '#7A0C2E',
    paddingHorizontal: 14,
    paddingVertical: 11,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  voucherTitle: {
    color: '#FFFFFF',
    fontSize: 14.5,
    fontWeight: '800',
  },
  voucherTabsRow: {
    flexDirection: 'row',
    backgroundColor: '#F1F5F9',
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  voucherTabBtn: {
    flex: 1,
    paddingVertical: 10,
    alignItems: 'center',
  },
  voucherTabBtnActive: {
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 2.5,
    borderBottomColor: '#7A0C2E',
  },
  voucherTabText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#64748B',
  },
  voucherTabTextActive: {
    color: '#7A0C2E',
    fontWeight: '800',
  },
  memberPointsBanner: {
    backgroundColor: '#FEF9C3',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#FDE047',
  },
  memberPointsBannerText: {
    color: '#854D0E',
    fontSize: 12,
    fontWeight: '700',
  },
  voucherErrBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#FEE2E2',
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  voucherErrText: {
    color: '#B91C1C',
    fontSize: 12,
    fontWeight: '700',
    flex: 1,
  },
  voucherCenterBox: {
    paddingVertical: 36,
    paddingHorizontal: 20,
    alignItems: 'center',
    gap: 8,
  },
  voucherEmptyText: {
    color: '#64748B',
    fontSize: 12.5,
    fontWeight: '600',
    textAlign: 'center',
  },
  voucherListScroll: {
    maxHeight: 280,
  },
  voucherRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
    gap: 10,
  },
  voucherCodeText: {
    fontSize: 13,
    fontWeight: '800',
    color: '#0F172A',
  },
  voucherSubText: {
    fontSize: 11.5,
    color: '#64748B',
    fontWeight: '600',
  },
  qtyStepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  qtyStepBtn: {
    width: 30,
    height: 30,
    borderRadius: 6,
    backgroundColor: '#E2E8F0',
    justifyContent: 'center',
    alignItems: 'center',
  },
  qtyStepText: {
    fontSize: 16,
    fontWeight: '800',
    color: '#0F172A',
  },
  qtyStepVal: {
    minWidth: 24,
    textAlign: 'center',
    fontSize: 13.5,
    fontWeight: '800',
    color: '#0F172A',
  },
  voucherLineTot: {
    width: 78,
    textAlign: 'right',
    fontSize: 13.5,
    fontWeight: '800',
    color: '#15803D',
  },
  voucherFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
    backgroundColor: '#F8FAFC',
    gap: 8,
  },
  voucherSummaryText: {
    fontSize: 13.5,
    fontWeight: '800',
    color: '#0F172A',
  },
  voucherClearBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 6,
    backgroundColor: '#E2E8F0',
  },
  voucherClearBtnText: {
    color: '#334155',
    fontSize: 12.5,
    fontWeight: '700',
  },
  voucherApplyBtn: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 6,
    backgroundColor: '#15803D',
  },
  voucherApplyBtnText: {
    color: '#FFFFFF',
    fontSize: 12.5,
    fontWeight: '800',
  },
  depositHeaderBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#E0F2FE',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
  },
  depositHeaderBtnActive: {
    backgroundColor: '#0284C7',
  },
  depositHeaderBtnText: {
    color: '#0369A1',
    fontSize: 12,
    fontWeight: '800',
  },
});
