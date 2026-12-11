<?php


namespace Mollie\Payment\Tests\Unit\extend\Application\Model;


use OxidEsales\TestingLibrary\UnitTestCase;

class UserTest extends UnitTestCase
{
    protected function setUp(): void
    {
        parent::setUp();

        \OxidEsales\Eshop\Core\DatabaseProvider::getDb()->execute("DELETE FROM oxobject2group WHERE oxobjectid = 'testUserId'");
    }

    protected function tearDown(): void
    {
        \OxidEsales\Eshop\Core\DatabaseProvider::getDb()->execute("DELETE FROM oxobject2group WHERE oxobjectid = 'testUserId'");

        parent::tearDown();
    }

    public function testMollieSetAutoGroups()
    {
        $sUserId = "testUserId";

        // "testcountry" is no home country, so the user is assigned to the standard group for foreign customers
        $oGroup = oxNew(\OxidEsales\Eshop\Application\Model\Groups::class);
        if ($oGroup->load('oxidforeigncustomer') === false) {
            $oGroup->setId('oxidforeigncustomer');
            $oGroup->oxgroups__oxactive = new \OxidEsales\Eshop\Core\Field(1);
            $oGroup->oxgroups__oxtitle = new \OxidEsales\Eshop\Core\Field('Foreign customer');
            $oGroup->save();
        }

        $oUser = new \Mollie\Payment\extend\Application\Model\User();
        $oUser->setId($sUserId);
        $oUser->oxuser__oxcountryid = new \OxidEsales\Eshop\Core\Field("testcountry");

        $oUser->mollieSetAutoGroups();

        $iCount = \OxidEsales\Eshop\Core\DatabaseProvider::getDb()->getOne("SELECT COUNT(OXID) FROM oxobject2group WHERE oxobjectid = ?", array($sUserId));

        $this->assertGreaterThan(0, $iCount);
    }

    /**
     * @param  string $sCountryId
     * @return array
     */
    protected function getTemporaryGuestGroupIds($sCountryId)
    {
        $oUser = oxNew(\OxidEsales\Eshop\Application\Model\User::class);
        $oUser->setId('mollieTemporaryGuest');
        $oUser->oxuser__oxcountryid = new \OxidEsales\Eshop\Core\Field($sCountryId);
        $oUser->mollieSetTemporaryGuestGroups();

        $aGroupIds = [];
        foreach ($oUser->getUserGroups() as $oGroup) {
            $aGroupIds[] = $oGroup->getId();
        }
        sort($aGroupIds);
        return $aGroupIds;
    }

    public function testMollieSetTemporaryGuestGroups()
    {
        foreach (['oxidnewcustomer', 'oxidnotyetordered', 'oxidforeigncustomer'] as $sGroupId) { // the shop may have no groups
            $oGroup = oxNew(\OxidEsales\Eshop\Application\Model\Groups::class);
            if ($oGroup->load($sGroupId) === false) {
                $oGroup->setId($sGroupId);
                $oGroup->oxgroups__oxactive = new \OxidEsales\Eshop\Core\Field(1);
                $oGroup->oxgroups__oxtitle = new \OxidEsales\Eshop\Core\Field($sGroupId);
                $oGroup->save();
            }
        }

        $aHomeCountries = \OxidEsales\Eshop\Core\Registry::getConfig()->getConfigParam('aHomeCountry');

        $this->assertEquals(['oxidnewcustomer', 'oxidnotyetordered'], $this->getTemporaryGuestGroupIds(current($aHomeCountries)));
        $this->assertEquals(['oxidforeigncustomer', 'oxidnotyetordered'], $this->getTemporaryGuestGroupIds('unknownCountry'));

        $iCount = \OxidEsales\Eshop\Core\DatabaseProvider::getDb()->getOne("SELECT COUNT(OXID) FROM oxobject2group WHERE oxobjectid = 'mollieTemporaryGuest'");
        $this->assertEquals(0, $iCount);
    }
}