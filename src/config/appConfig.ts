// =============================================================================
// OWNER CONFIGURATION (Super Admin Single Source of Truth)
// Seeded with existing owner emails from Prompt 01 config.
// =============================================================================
export const OWNER_EMAIL = 'admin@sendxbd.com';
export const PROJECT_OWNER_GOOGLE_EMAIL = 'sadikulislam45974@gmail.com';
export const SUPER_ADMIN_EMAILS: readonly string[] = [
  OWNER_EMAIL,
  PROJECT_OWNER_GOOGLE_EMAIL,
];

export interface SeedPlanDefinition {
  id: string;
  name: string;
  smsCount: number;
  priceBdt: number;
  isPopular: boolean;
  sortOrder: number;
}

/**
 * Used ONLY to seed Firestore `plans` collection when it is completely empty.
 * Never rendered as a hardcoded fallback over saved Firestore plan data.
 */
export const INITIAL_SEED_PLANS: SeedPlanDefinition[] = [
  {
    id: 'starter',
    name: 'Starter',
    smsCount: 500,
    priceBdt: 149,
    isPopular: false,
    sortOrder: 1,
  },
  {
    id: 'growth',
    name: 'Growth',
    smsCount: 2000,
    priceBdt: 499,
    isPopular: true,
    sortOrder: 2,
  },
  {
    id: 'business',
    name: 'Business',
    smsCount: 5000,
    priceBdt: 999,
    isPopular: false,
    sortOrder: 3,
  },
];

export const DEFAULT_PUBLIC_SETTINGS = {
  contactPhone: '+880 1XXX-XXXXXX',
  contactEmail: 'support@sendxbd.com',
  contactAddress: 'ঢাকা, বাংলাদেশ',
};

export const DEFAULT_SIM_ALERT_SETTINGS = {
  thresholdHigh: 200,
  thresholdMedium: 100,
  thresholdLow: 50,
  hardStopOnEmptyStock: true,
};

export const BD_OPERATORS = ['Robi', 'Grameenphone', 'Banglalink', 'Teletalk'] as const;
export type BdOperator = (typeof BD_OPERATORS)[number];
