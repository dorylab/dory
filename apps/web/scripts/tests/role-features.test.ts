import assert from 'node:assert/strict';
import test from 'node:test';
import { builtinGrants, organizationStatements, type OrganizationCapability, type OrganizationGrants } from '@dory/shared/types/organization';
import { featureCapabilities, mainFeatures, moreFeatures, reservedFeatures, selectedLevel, setFeatureGrants, teamFeatures } from '../../lib/organization/role-features';

const features = [...mainFeatures, ...moreFeatures, ...teamFeatures, ...reservedFeatures];
test('every permission belongs to exactly one feature control', () => {
    const caps = features.flatMap(featureCapabilities).sort();
    assert.deepEqual(
        caps,
        Object.entries(organizationStatements)
            .flatMap(([key, actions]) => actions.map(action => key + '.' + action))
            .sort(),
    );
});
test('all feature levels round-trip without altering partial legacy grants', () => {
    const existing: OrganizationGrants = { connection: ['delete'], member: ['update'], invitation: ['cancel'], sql: ['write'] };
    for (const feature of features) {
        const caps = featureCapabilities(feature);
        const preserved = setFeatureGrants(existing, caps, []);
        for (const level of feature.levels) {
            const updated = setFeatureGrants(existing, caps, level.grants);
            assert.equal(selectedLevel(feature, updated), level.label);
            assert.deepEqual(setFeatureGrants(updated, caps, []), preserved);
        }
    }
    assert.equal(selectedLevel(mainFeatures[0], existing), 'Custom');
});
test('viewer and data analyst have independent work, reports, SQL and exports', () => {
    const levels = (grants: OrganizationGrants) => Object.fromEntries(mainFeatures.map(feature => [feature.label, selectedLevel(feature, grants)]));
    assert.deepEqual(levels(builtinGrants.viewer), { Sources: 'None', SQL: 'None', Work: 'None', Reports: 'View', Knowledge: 'None', Import: 'None', Export: 'None' });
    const analyst = levels(builtinGrants.dataAnalyst);
    assert.deepEqual([analyst.Work, analyst.Reports, analyst.SQL, analyst.Export], ['Collaborate', 'Edit', 'Query', 'Allowed']);
    const enabled: OrganizationCapability[] = ['report.read'];
    assert.deepEqual(setFeatureGrants({}, enabled, enabled), { report: ['read'] });
});

test('internal and public sharing are independent and never implied by export or report editing', () => {
    const sharing = (grants: OrganizationGrants) => (grants.report ?? []).filter(value => value.startsWith('share'));
    for (const grants of [builtinGrants.owner, builtinGrants.admin]) assert.deepEqual(sharing(grants), ['shareInternal', 'sharePublic']);
    assert.deepEqual(sharing(builtinGrants.dataAnalyst), ['shareInternal']);
    for (const grants of [builtinGrants.viewer, builtinGrants.member]) assert.deepEqual(sharing(grants), []);
    const legacy: OrganizationGrants = { report: ['read', 'write'], exports: ['run'] };
    assert.deepEqual(sharing(legacy), []);
    for (const name of ['shareInternal', 'sharePublic'] as const) {
        const caps: OrganizationCapability[] = [`report.${name}`];
        const updated = setFeatureGrants(legacy, caps, caps);
        assert.deepEqual(sharing(updated), [name]);
        assert.deepEqual(setFeatureGrants(updated, caps, []), legacy);
    }
});
