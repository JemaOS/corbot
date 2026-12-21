import { db, now } from '../db.js';
import '../db-config.js';
import { newId } from '../lib/ids.js';
import { hub } from '../lib/hub.js';
import { createBot, UserError } from '../bots.js';
import { listRoutines } from '../store.js';
import { scheduleRoutine } from '../routines.js';
import { getTemplate } from '../marketplace.js';
import { TEAM_LIBRARY_SKILLS } from './team-skills.js';
import { VERIFIED_SKILLS } from './skills.js';

/**
 * A team: a whole company in one click. Each pack is a list of ready-made agents; installing it adds
 * them all, as far as the account has room for, and remembers what it added so the whole thing can be
 * taken back in one click.
 */

export interface TeamPack {
  id: string;
  name: string;
  description: string;
  /** Template ids, in the order they are added. */
  members: string[];
}

export const TEAM_PACKS: TeamPack[] = [
  {
    id: 'tech', name: 'Tech company', description: 'A technical direction, a project lead, architecture, code review, tests and infrastructure.',
    members: ['cto', 'it-project-manager', 'systems-architect', 'code-reviewer', 'test-writer', 'devops-engineer'],
  },
  {
    id: 'marketing', name: 'Marketing agency', description: 'Strategy, copy, content, SEO, social media and brand.',
    members: ['marketing-manager', 'copywriter', 'content-manager', 'seo-manager', 'social-media-manager', 'brand-manager'],
  },
  {
    id: 'sales', name: 'Sales team', description: 'A sales director, field and inside sales, account management, presales and customer success.',
    members: ['sales-director', 'b2b-sales-rep', 'inside-sales-advisor', 'account-manager', 'presales-engineer', 'customer-success-manager'],
  },
  {
    id: 'support', name: 'Support team', description: 'A contact centre lead, two levels of support, after-sales and chat.',
    members: ['contact-center-manager', 'support-agent-l1', 'support-agent-l2', 'chat-support-agent', 'after-sales-manager'],
  },
  {
    id: 'finance', name: 'Finance and admin', description: 'Accounting, controlling, treasury, payroll, billing and analysis.',
    members: ['general-accountant', 'management-controller', 'treasurer', 'payroll-manager', 'billing-manager', 'financial-analyst'],
  },
  {
    id: 'people', name: 'HR and legal', description: 'Recruiting, HR, training, corporate and contract law, data protection.',
    members: ['recruiter', 'hr-generalist', 'training-officer', 'corporate-counsel', 'contract-counsel', 'data-protection-officer'],
  },
  {
    id: 'saas-startup', name: 'SaaS startup', description: 'Product, engineering, growth and customer success in one small team.',
    members: ['cto', 'product-owner', 'scrum-master', 'code-reviewer', 'test-writer', 'devops-engineer', 'growth-marketer', 'customer-success-manager'],
  },
  {
    id: 'web-agency', name: 'Web agency', description: 'Design, copy, build and SEO for client sites.',
    members: ['digital-project-manager', 'wireframe-describer', 'design-critic', 'copywriter', 'code-reviewer', 'seo-manager'],
  },
  {
    id: 'ecommerce', name: 'E-commerce store', description: 'The shop, its stock, its deliveries, its returns and its campaigns.',
    members: ['ecommerce-manager', 'merchandising-manager', 'ecommerce-logistics-manager', 'product-returns-agent', 'ecommerce-support-advisor', 'digital-marketing-officer', 'stock-watcher'],
  },
  {
    id: 'it-services', name: 'IT services company', description: 'Networks, servers, workstations and the help desk.',
    members: ['network-admin', 'linux-admin', 'windows-admin', 'support-level-1', 'support-level-2', 'workstation-fleet-admin', 'monitoring-supervisor'],
  },
  {
    id: 'cybersecurity', name: 'Cybersecurity team', description: 'Security leadership, monitoring, testing and the legal side of it.',
    members: ['ciso', 'security-engineer', 'soc-analyst', 'pentester', 'devsecops-engineer', 'digital-it-counsel'],
  },
  {
    id: 'data-team', name: 'Data and analytics', description: 'From raw data to dashboards and forecasts.',
    members: ['data-analyst', 'query-analyst', 'data-cleaner', 'dashboard-maker', 'forecaster', 'weekly-reporter'],
  },
  {
    id: 'automation', name: 'Automation team', description: 'The repetitive work of the office, done by Bots.',
    members: ['report-automator', 'invoice-chaser', 'ticket-keeper', 'social-posts', 'site-monitor', 'backup-keeper'],
  },
  {
    id: 'platform', name: 'Platform team', description: 'Cloud, reliability, architecture, databases and monitoring.',
    members: ['devops-engineer', 'sre-engineer', 'cloud-architect', 'systems-architect', 'dba', 'monitoring-supervisor'],
  },
  {
    id: 'product-team', name: 'Product team', description: 'Discovery, specs, design and the launch.',
    members: ['product-owner', 'market-analyst', 'brief-writer', 'wireframe-describer', 'product-namer', 'gtm-launch-manager'],
  },
  {
    id: 'retail-shop', name: 'Retail shop', description: 'The shop floor, the stock and the customers.',
    members: ['store-manager', 'store-salesperson', 'merchandising-manager', 'inventory-manager', 'product-returns-agent'],
  },
  {
    id: 'b2b-sales', name: 'B2B sales team', description: 'Field sales, accounts, presales, bids and sales operations.',
    members: ['sales-director', 'b2b-sales-rep', 'account-manager', 'presales-engineer', 'sales-ops-manager', 'bid-manager'],
  },
  {
    id: 'franchise', name: 'Franchise network', description: 'The network, its shops and what they sell.',
    members: ['franchise-network-manager', 'store-manager', 'merchandising-manager', 'territorial-marketing-officer', 'training-officer'],
  },
  {
    id: 'export-import', name: 'Export and import', description: 'Customs, freight, compliance and the contracts behind them.',
    members: ['export-officer', 'customs-officer', 'international-freight-coordinator', 'export-compliance-officer', 'international-business-counsel'],
  },
  {
    id: 'key-accounts', name: 'Key accounts', description: 'The biggest customers, looked after properly.',
    members: ['key-account-negotiator', 'account-development-officer', 'account-manager', 'customer-success-manager', 'pricing-manager'],
  },
  {
    id: 'inside-sales', name: 'Inside sales', description: 'Prospecting, follow-up and the phone.',
    members: ['inside-sales-advisor', 'telemarketer', 'sales-followup-officer', 'direct-sales-advisor', 'sales-ops-manager'],
  },
  {
    id: 'partnerships', name: 'Partnerships', description: 'Resellers, partners and the deals that come with them.',
    members: ['partnerships-officer', 'reseller-network-manager', 'business-developer', 'bid-manager', 'trade-show-manager'],
  },
  {
    id: 'content-studio', name: 'Content studio', description: 'Planning, writing, editing and publishing.',
    members: ['content-manager', 'copywriter', 'content-planner', 'editor-in-chief', 'social-media-manager', 'seo-manager'],
  },
  {
    id: 'brand-agency', name: 'Brand agency', description: 'Names, colours, logos, layouts and the words that go with them.',
    members: ['brand-manager', 'brand-guide', 'logo-critic', 'color-analyst', 'layout-advisor', 'microcopy-writer'],
  },
  {
    id: 'pr-communication', name: 'PR and communication', description: 'Internal and external communication, press and crisis.',
    members: ['pr-officer', 'external-communication-officer', 'internal-communication-officer', 'crisis-communication-manager', 'media-planner'],
  },
  {
    id: 'social-media', name: 'Social media team', description: 'Posts, creators, video and the calendar.',
    members: ['social-media-manager', 'social-posts', 'influencer-partnerships-officer', 'video-marketing-officer', 'content-manager'],
  },
  {
    id: 'video-production', name: 'Video production', description: 'From script to sound, on time.',
    members: ['director', 'video-editor', 'audiovisual-producer', 'sound-engineer', 'motion-designer', 'screenwriter'],
  },
  {
    id: 'podcast-radio', name: 'Podcast and radio', description: 'The show, the sound, the audience and the rights.',
    members: ['radio-podcast-host', 'sound-engineer', 'editorial-production-manager', 'content-distribution-manager', 'audience-subscriptions-manager'],
  },
  {
    id: 'publishing', name: 'Publishing house', description: 'Books, editing, rights and the cover.',
    members: ['book-editor', 'editor-in-chief', 'proofreader', 'novelist', 'rights-licensing-manager', 'graphic-designer'],
  },
  {
    id: 'translation', name: 'Translation agency', description: 'Translating, localising and proofreading.',
    members: ['document-translator', 'content-localizer', 'proofreader', 'formatter', 'project-coordinator'],
  },
  {
    id: 'newsroom', name: 'Newsroom', description: 'Reporting, checking, producing and distributing.',
    members: ['journalist', 'editor-in-chief', 'fact-checker', 'editorial-production-manager', 'content-distribution-manager', 'audience-subscriptions-manager'],
  },
  {
    id: 'photo-design', name: 'Photo and design studio', description: 'Pictures, graphics and motion.',
    members: ['photographer', 'graphic-designer', 'motion-designer', 'layout-advisor', 'color-analyst'],
  },
  {
    id: 'music-studio', name: 'Music and sound', description: 'Composing, recording and the rights to it all.',
    members: ['musician-composer', 'sound-engineer', 'radio-podcast-host', 'rights-licensing-manager'],
  },
  {
    id: 'accounting-firm', name: 'Accounting firm', description: 'Bookkeeping, tax, payroll and audits for clients.',
    members: ['general-accountant', 'tax-manager', 'management-controller', 'payroll-manager', 'external-audit-assistant', 'accounting-assistant'],
  },
  {
    id: 'law-firm', name: 'Law firm', description: 'Corporate, contracts, employment and litigation.',
    members: ['corporate-counsel', 'contract-counsel', 'employment-law-counsel', 'litigation-officer', 'notary-assistant', 'legal-assistant'],
  },
  {
    id: 'insurance', name: 'Insurance broker', description: 'Policies, claims and the advice that goes with them.',
    members: ['insurance-claims-handler', 'insurance-risk-officer', 'bank-client-advisor', 'wealth-advisor', 'credit-analyst'],
  },
  {
    id: 'bank-fintech', name: 'Bank and fintech', description: 'Clients, credit, controls and compliance.',
    members: ['bank-client-advisor', 'credit-analyst', 'aml-kyc-officer', 'treasurer', 'internal-control-manager', 'compliance-officer'],
  },
  {
    id: 'compliance', name: 'Compliance and GDPR', description: 'Rules, data protection, ethics and the watch on new laws.',
    members: ['compliance-officer', 'data-protection-officer', 'gdpr-operations-lead', 'ethics-officer', 'legal-watch-officer'],
  },
  {
    id: 'real-estate-legal', name: 'Property law', description: 'Deeds, leases, valuations and the building itself.',
    members: ['real-estate-counsel', 'notary-assistant', 'property-valuer', 'condo-manager', 'rental-manager'],
  },
  {
    id: 'collections', name: 'Billing and collections', description: 'Invoices, reminders and the money that is late.',
    members: ['billing-manager', 'collections-officer', 'accounts-receivable-clerk', 'daily-cash-manager', 'credit-analyst'],
  },
  {
    id: 'recruitment-agency', name: 'Recruitment agency', description: 'Sourcing, interviews, offers and onboarding.',
    members: ['recruiter', 'apprenticeship-recruiter', 'hr-generalist', 'interview-prep', 'employer-brand-lead', 'onboarding-officer'],
  },
  {
    id: 'training-center', name: 'Training centre', description: 'Courses, trainers, materials and exams.',
    members: ['training-center-manager', 'adult-trainer', 'instructional-designer', 'continuing-education-advisor', 'career-counselor', 'exam-corrector'],
  },
  {
    id: 'hr-team', name: 'HR team', description: 'People, pay, time off and wellbeing.',
    members: ['hr-generalist', 'recruiter', 'payroll-officer', 'time-absence-manager', 'compensation-benefits-lead', 'workplace-wellbeing-officer'],
  },
  {
    id: 'consulting-firm', name: 'Consulting firm', description: 'Diagnosis, strategy, change and the proposal that starts it.',
    members: ['org-consultant', 'market-analyst', 'project-manager', 'executive-coach', 'change-manager', 'proposal-writer'],
  },
  {
    id: 'pmo', name: 'Project management office', description: 'Portfolio, budgets, risks and delivery.',
    members: ['pmo-lead', 'program-director', 'project-budget-manager', 'delivery-manager', 'risk-manager', 'project-coordinator'],
  },
  {
    id: 'transformation', name: 'Digital transformation', description: 'From the old way of working to the new one.',
    members: ['digital-transformation-lead', 'change-manager', 'dsi', 'process-engineer', 'training-officer', 'innovation-lead'],
  },
  {
    id: 'small-business', name: 'Small business', description: 'The admin, the quotes and the follow-up of a one-person company.',
    members: ['admin-helper', 'quote-comparer', 'budget-keeper', 'task-reminder', 'invoice-chaser', 'shopping-helper'],
  },
  {
    id: 'manufacturing', name: 'Manufacturing plant', description: 'Production, quality, maintenance and safety.',
    members: ['production-manager', 'production-scheduler', 'process-engineer', 'quality-engineer', 'maintenance-manager', 'shop-floor-manager', 'hse-engineer'],
  },
  {
    id: 'engineering-firm', name: 'Engineering firm', description: 'Design, calculations, methods and validation.',
    members: ['mechanical-engineer', 'electrical-engineer', 'structural-engineer', 'methods-engineer', 'cad-drafter', 'design-office-manager', 'test-validation-engineer'],
  },
  {
    id: 'maintenance', name: 'Maintenance team', description: 'Keeping the machines and the building running.',
    members: ['maintenance-manager', 'maintenance-technician', 'reliability-engineer', 'hvac-solar-installer', 'equipment-fleet-manager', 'facility-maintenance-manager'],
  },
  {
    id: 'energy', name: 'Energy and renewables', description: 'Decarbonisation, production and the impact of it all.',
    members: ['energy-decarbonation-manager', 'renewable-energy-engineer', 'thermal-energy-engineer', 'environmental-impact-analyst', 'climatologist'],
  },
  {
    id: 'logistics', name: 'Logistics company', description: 'Trucks, warehouses, routes and customs.',
    members: ['transport-manager', 'fleet-manager', 'warehouse-manager', 'order-picking-lead', 'route-coordinator', 'shipping-manager', 'customs-officer'],
  },
  {
    id: 'supply-chain', name: 'Supply chain', description: 'Buying, stock, suppliers and their quality.',
    members: ['supply-chain-manager', 'purchasing-manager', 'procurement-buyer', 'inventory-manager', 'supplier-quality-manager', 'supplier-relations-officer'],
  },
  {
    id: 'quality-safety', name: 'Quality and safety', description: 'Standards, audits and the people on the floor.',
    members: ['quality-manager', 'hse-engineer', 'operations-safety-manager', 'metrology-inspector', 'risk-manager'],
  },
  {
    id: 'construction-company', name: 'Construction company', description: 'Sites, costs, safety and the client.',
    members: ['site-manager', 'works-supervisor', 'construction-economist', 'quantity-surveyor', 'site-safety-officer', 'construction-project-lead', 'maitre-d-oeuvre'],
  },
  {
    id: 'architecture-studio', name: 'Architecture studio', description: 'Design, surveys, models and the handover.',
    members: ['architect', 'bim-coordinator', 'cad-drafter', 'land-surveyor', 'building-diagnostician', 'snagging-manager'],
  },
  {
    id: 'real-estate-agency', name: 'Real estate agency', description: 'Sales, rentals, valuations and the owners.',
    members: ['real-estate-agent', 'property-valuer', 'rental-manager', 'property-portfolio-manager', 'developer-client-relations', 'condo-manager'],
  },
  {
    id: 'property-management', name: 'Property management', description: 'Buildings, tenants, maintenance and compliance.',
    members: ['condo-manager', 'rental-manager', 'facility-maintenance-manager', 'housing-programme-manager', 'building-compliance-officer'],
  },
  {
    id: 'renovation', name: 'Renovation company', description: 'Every trade on the same job site.',
    members: ['multi-trade-renovator', 'carpenter-joiner', 'electrician', 'plumber-heating', 'mason', 'tiler', 'house-painter'],
  },
  {
    id: 'property-development', name: 'Property development', description: 'From land to keys.',
    members: ['property-development-assistant', 'developer-client-relations', 'construction-project-lead', 'construction-economist', 'geotechnical-engineer', 'property-valuer'],
  },
  {
    id: 'auto-repair', name: 'Auto repair shop', description: 'The workshop, the parts and the customers.',
    members: ['auto-mechanic', 'body-shop-technician', 'equipment-fleet-manager', 'product-returns-agent', 'store-salesperson'],
  },
  {
    id: 'beauty-salon', name: 'Beauty salon', description: 'The chair, the bookings and the regulars.',
    members: ['beauty-therapist', 'hairdresser', 'barber', 'spa-manager', 'phone-receptionist', 'loyalty-specialist'],
  },
  {
    id: 'cleaning-services', name: 'Cleaning company', description: 'Teams, rounds and the people who do the work.',
    members: ['cleaning-operations', 'field-operations-manager', 'route-coordinator', 'operations-safety-manager', 'hr-assistant'],
  },
  {
    id: 'landscaping', name: 'Landscaping company', description: 'Gardens, trees and the rounds.',
    members: ['landscaper-gardener', 'forester', 'biodiversity-manager', 'route-coordinator', 'quote-comparer'],
  },
  {
    id: 'moving-company', name: 'Moving company', description: 'Boxes, trucks and the route.',
    members: ['removal-mover', 'transport-manager', 'route-coordinator', 'warehouse-manager', 'quote-comparer'],
  },
  {
    id: 'bakery', name: 'Bakery', description: 'The oven, the counter and the deliveries.',
    members: ['baker-pastry', 'store-manager', 'inventory-manager', 'delivery-tracker', 'quote-comparer'],
  },
  {
    id: 'craft-workshop', name: 'Craft workshop', description: 'Making, repairing and restoring, one piece at a time.',
    members: ['tailor-dressmaker', 'cobbler-alterations', 'art-restorer', 'florist', 'carpenter-joiner'],
  },
  {
    id: 'medical-practice', name: 'Medical practice', description: 'The desk, the notes, the care and the billing.',
    members: ['medical-secretary', 'gp-documentation-assistant', 'nurse-coordinator', 'medical-billing-coder', 'care-quality-manager'],
  },
  {
    id: 'dental-clinic', name: 'Dental clinic', description: 'Chair side, front desk and billing.',
    members: ['dental-assistant', 'medical-secretary', 'medical-billing-coder', 'care-quality-manager', 'phone-receptionist'],
  },
  {
    id: 'pharmacy', name: 'Pharmacy', description: 'Prescriptions, stock and the counter.',
    members: ['pharmacist-documentation-assistant', 'pharmacy-preparator', 'medical-billing-coder', 'inventory-manager'],
  },
  {
    id: 'home-care', name: 'Home care', description: 'The people at home, their visits and their care.',
    members: ['home-care-coordinator', 'home-care-assistant', 'care-assistant', 'ehpad-manager', 'care-quality-manager'],
  },
  {
    id: 'vet-clinic', name: 'Veterinary clinic', description: 'Animals, their owners and the lab.',
    members: ['vet-followup-assistant', 'medical-secretary', 'lab-technician', 'medical-billing-coder'],
  },
  {
    id: 'wellness-studio', name: 'Wellness studio', description: 'Movement, food, sleep and the mind.',
    members: ['fitness-coach', 'dietitian', 'psychologist-notes-assistant', 'sleep-helper', 'occupational-therapist'],
  },
  {
    id: 'clinical-research', name: 'Clinical research', description: 'Studies, data and the paperwork that proves it.',
    members: ['clinical-research-assistant', 'biostatistician', 'lab-technician', 'testing-lab-manager', 'medical-billing-coder'],
  },
  {
    id: 'primary-school', name: 'Primary school', description: 'Classes, the school office and the children who need more.',
    members: ['primary-teacher', 'school-principal', 'school-life-manager', 'school-librarian', 'special-needs-assistant', 'pedagogical-coordinator'],
  },
  {
    id: 'high-school', name: 'Secondary school', description: 'Teachers, exams and the life of the school.',
    members: ['high-school-teacher', 'middle-school-teacher', 'school-principal', 'exam-corrector', 'school-relations-lead', 'math-teacher', 'science-teacher'],
  },
  {
    id: 'university', name: 'University', description: 'Lectures, labs, internships and the library.',
    members: ['university-lecturer', 'engineering-school-teacher', 'pedagogical-coordinator', 'school-librarian', 'internship-tutor', 'science-teacher'],
  },
  {
    id: 'language-school', name: 'Language school', description: 'Courses, levels and exams.',
    members: ['fle-teacher', 'adult-trainer', 'training-center-manager', 'online-tutor', 'exam-corrector'],
  },
  {
    id: 'online-training', name: 'Online training', description: 'Designing courses, teaching and following learners.',
    members: ['instructional-designer', 'online-tutor', 'learning-assistant', 'training-center-manager', 'continuing-education-advisor'],
  },
  {
    id: 'restaurant', name: 'Restaurant', description: 'The kitchen, the floor and the cellar.',
    members: ['restaurant-manager', 'head-chef', 'sous-chef', 'floor-manager', 'sommelier', 'bartender'],
  },
  {
    id: 'hotel', name: 'Hotel', description: 'Front desk, rooms, revenue and the spa.',
    members: ['hotel-manager', 'receptionist', 'housekeeping-manager', 'revenue-manager', 'spa-manager'],
  },
  {
    id: 'catering-events', name: 'Catering and events', description: 'Weddings, shows and the food that goes with them.',
    members: ['caterer', 'collective-catering-manager', 'event-project-manager', 'wedding-planner', 'stage-manager'],
  },
  {
    id: 'bnb-campsite', name: 'Bed and breakfast and campsite', description: 'Guests, rooms and the season.',
    members: ['bnb-host', 'campsite-manager', 'receptionist', 'housekeeping-manager'],
  },
  {
    id: 'travel-agency', name: 'Travel agency', description: 'Trips, guides and the claims when it goes wrong.',
    members: ['travel-agency-manager', 'tour-guide', 'travel-planner', 'customer-claims-handler'],
  },
  {
    id: 'town-hall', name: 'Town hall', description: 'Registry, planning, the desk and the public.',
    members: ['civil-registry-officer', 'urban-planning-officer', 'municipal-technical-manager', 'public-desk-officer', 'public-communication-officer', 'public-procurement-buyer'],
  },
  {
    id: 'association', name: 'Association', description: 'Members, money, sport and culture.',
    members: ['association-director', 'fundraising-officer', 'association-sport-officer', 'citizen-participation-officer', 'cultural-policy-officer'],
  },
  {
    id: 'ngo-projects', name: 'NGO and European projects', description: 'Projects, funding and the people they serve.',
    members: ['european-projects-coordinator', 'state-mission-officer', 'fundraising-officer', 'social-action-manager', 'public-procurement-buyer'],
  },
  {
    id: 'social-services', name: 'Social services', description: 'People, housing and the help they need.',
    members: ['social-worker-assistant', 'social-action-manager', 'housing-social-manager', 'disability-diversity-officer', 'workplace-wellbeing-officer'],
  },
  {
    id: 'research-lab', name: 'Research lab', description: 'Researchers, the lab and the numbers.',
    members: ['life-science-researcher', 'physical-science-researcher', 'lab-engineer', 'biostatistician', 'rnd-manager', 'testing-lab-manager'],
  },
  {
    id: 'environmental-office', name: 'Environmental office', description: 'Ecology, impact, water and protected areas.',
    members: ['ecologist', 'environment-rse-manager', 'environmental-impact-analyst', 'biodiversity-manager', 'protected-areas-officer', 'water-treatment-engineer'],
  },
  {
    id: 'farm', name: 'Farm', description: 'Fields, animals, the cellar and the stock.',
    members: ['farm-operator', 'agronomist', 'livestock-farmer', 'winemaker-oenologist', 'inventory-manager'],
  },
  {
    id: 'waste-management', name: 'Waste and circular economy', description: 'What is thrown away, and what can be reused.',
    members: ['waste-circular-economy-manager', 'water-treatment-engineer', 'air-quality-noise-manager', 'environmental-impact-analyst', 'transport-compliance-officer'],
  },
];

export interface TeamPackView extends TeamPack {
  agents: { id: string; name: string; label: string; description: string }[];
  missing: string[];
  /** Library skills added to every new Bot of the pack, when they are in the account's library. */
  skills: number;
}

export function listPacks(): TeamPackView[] {
  return TEAM_PACKS.map((p) => {
    const agents: TeamPackView['agents'] = [];
    const missing: string[] = [];
    for (const id of p.members) {
      const t = getTemplate(id);
      if (t) agents.push({ id, name: t.name, label: t.label ?? '', description: t.description ?? '' });
      else missing.push(id);
    }
    const have = new Set((db.prepare('SELECT lower(name) n FROM skill_library').all() as any[]).map((r) => r.n));
    const verifiedNames = new Map(VERIFIED_SKILLS.map((v) => [v.id, v.name.trim().toLowerCase()]));
    const skills = (TEAM_LIBRARY_SKILLS[p.id] ?? []).filter((n) => have.has(n.toLowerCase()) || verifiedNames.has(n)).length;
    return { ...p, agents, missing, skills };
  });
}

/** Add one ready-made agent, the way the marketplace does, plus the team's matching library skills. */
function installTemplate(userId: string, templateId: string, extraSkills: { name: string; body: string; description: string }[] = []): string {
  const t = getTemplate(templateId);
  if (!t) throw new UserError('This agent is no longer available.');
  const bot = createBot(userId, { name: t.name, label: t.label, description: t.description, instructions: t.instructions, avatarShape: t.avatarShape, avatarColor: t.avatarColor, mode: t.mode });
  const at = now();
  const taken = new Set(t.skills.map((s) => s.name.trim().toLowerCase()));
  db.transaction(() => {
    for (const s of [...t.skills, ...extraSkills]) {
      const key = s.name.trim().toLowerCase();
      if (taken.has(key)) continue;
      taken.add(key);
      db.prepare('INSERT INTO skills(id,bot_id,name,body,description,created_at,updated_at) VALUES (?,?,?,?,?,?,?)').run(newId('skl'), bot.id, s.name, s.body, s.description, at, at);
    }
    for (const r of t.routines) db.prepare('INSERT INTO routines(id,bot_id,name,prompt,schedule,timezone,enabled,created_at) VALUES (?,?,?,?,?,?,1,?)').run(newId('rt'), bot.id, r.name, r.prompt, r.schedule, r.timezone, at);
  })();
  for (const r of listRoutines(bot.id)) scheduleRoutine(r);
  hub.emit(userId, { type: 'routines', botId: bot.id });
  return bot.id;
}

/**
 * The library skills for a pack. A map entry is either a library name or a verified skill id: when
 * the account lacks the verified skill it is added to the library on the spot (marked "verified"),
 * so a team installed today still brings every skill it promises.
 */
function librarySkillsFor(userId: string, packId: string, extraNames: Set<string> = new Set()): { name: string; body: string; description: string }[] {
  const names = TEAM_LIBRARY_SKILLS[packId];
  if (!names?.length) return [];
  const out: { name: string; body: string; description: string }[] = [];
  const seen = new Set<string>();
  const byName = db.prepare('SELECT name, body, description FROM skill_library WHERE user_id=? AND lower(name)=lower(?)');
  const addRow = (row: any) => {
    const k = String(row.name).trim().toLowerCase();
    if (!row?.body || seen.has(k) || extraNames.has(k)) return;
    seen.add(k);
    out.push({ name: row.name, body: row.body, description: row.description ?? '' });
  };
  for (const entry of names) {
    // 1) the name as written (best-of / imported skill in the library).
    const direct = byName.get(userId, entry) as any;
    if (direct?.body) { addRow(direct); continue; }
    // 2) a verified skill: in the library under its own name, or created there now.
    const v = VERIFIED_SKILLS.find((s) => s.id === entry);
    if (!v) continue;
    const already = byName.get(userId, v.name) as any;
    if (already?.body) { addRow(already); continue; }
    db.prepare("INSERT INTO skill_library(id,user_id,name,description,body,source,created_at,updated_at) VALUES (?,?,?,?,?,'verified',?,?)")
      .run(newId('lib'), userId, v.name, v.description, v.body, now(), now());
    addRow({ name: v.name, body: v.body, description: v.description });
  }
  return out;
}

/**
 * Install a pack. The account's limit is a hard stop: what fits is added, and the rest is reported,
 * so a person never ends up with half a company and no idea why.
 */
export function installPack(userId: string, packId: string, limit: number): { installId: string; created: string[]; skipped: string[]; reason?: string } {
  const pack = TEAM_PACKS.find((p) => p.id === packId);
  if (!pack) throw new UserError('This team does not exist.');
  const installId = newId('tmi');
  const created: string[] = [];
  const skipped: string[] = [];
  let reason: string | undefined;
  const packSkills = new Set<string>();
  for (const id of pack.members) for (const s of getTemplate(id)?.skills ?? []) packSkills.add(s.name.trim().toLowerCase());
  const extra = librarySkillsFor(userId, pack.id, packSkills);
  for (const id of pack.members) {
    if (db.prepare('SELECT COUNT(*) AS n FROM bots WHERE user_id=? AND COALESCE(kind,\'agent\')<>\'room\' AND deleted_at IS NULL').get(userId) as any as number >= limit) {
      skipped.push(id);
      reason = 'This account has no room for more Bots.';
      continue;
    }
    try { created.push(installTemplate(userId, id, extra)); }
    catch (e: any) { skipped.push(id); reason = e?.message ?? reason; }
  }
  if (created.length) {
    db.prepare('INSERT INTO team_installs(id,user_id,pack_id,bot_ids,created_at) VALUES (?,?,?,?,?)')
      .run(installId, userId, pack.id, JSON.stringify(created), now());
  }
  hub.emit(userId, { type: 'roster' });
  return { installId, created, skipped, reason };
}

export function lastInstalls(userId: string): { id: string; packId: string; bots: number; createdAt: number }[] {
  return (db.prepare('SELECT * FROM team_installs WHERE user_id=? ORDER BY created_at DESC LIMIT 10').all(userId) as any[])
    .map((r) => ({ id: r.id, packId: r.pack_id, bots: (JSON.parse(r.bot_ids) as string[]).length, createdAt: r.created_at }));
}

export function installBots(userId: string, installId: string): string[] {
  const row = db.prepare('SELECT bot_ids FROM team_installs WHERE id=? AND user_id=?').get(installId, userId) as any;
  if (!row) throw new UserError('This installation does not exist.');
  const ids = JSON.parse(row.bot_ids) as string[];
  db.prepare('DELETE FROM team_installs WHERE id=? AND user_id=?').run(installId, userId);
  return ids;
}
