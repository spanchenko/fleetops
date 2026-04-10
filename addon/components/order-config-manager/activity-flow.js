/* eslint-disable no-undef */
import Component from '@glimmer/component';
import ObjectProxy from '@ember/object/proxy';
import { tracked } from '@glimmer/tracking';
import { inject as service } from '@ember/service';
import { action } from '@ember/object';
import { isArray } from '@ember/array';
import { next } from '@ember/runloop';
import { task } from 'ember-concurrency';
import lowercase from 'ember-cli-string-helpers/utils/lowercase';
import generateUUID from '@fleetbase/ember-core/utils/generate-uuid';
import inlineTask from '@fleetbase/ember-core/utils/inline-task';
import createFlowActivity from '../../utils/create-flow-activity';
import contextComponentCallback from '@fleetbase/ember-core/utils/context-component-callback';

/**
 * Manages the activity flow for order configuration, allowing users to create, edit, and view a sequence of activities.
 * @extends Component
 */
export default class OrderConfigManagerActivityFlowComponent extends Component {
    @service resourceContextPanel;
    @service notifications;
    @service intl;
    @service abilities;

    /**
     * Represents the current state of the activity flow.
     * @type {Object}
     */
    @tracked flow = {};

    /**
     * An array of activity codes that should not be modified.
     * @type {Array.<string>}
     */
    @tracked immutableActivities = ['created', 'dispatched', 'started'];

    /**
     * The configuration data for the activity flow.
     * @type {Object}
     */
    @tracked config;

    /**
     * JointJS paper instance where the graph is rendered.
     * @type {Object}
     */
    @tracked paper;

    /**
     * JointJS graph instance representing the activity flow.
     * @type {Object}
     */
    @tracked graph;

    /**
     * Checks if listener pointerdown listener is called.
     *
     * @type {Boolean}
     */
    @tracked listeningForClicks = false;

    /**
     * Initializes the component with the given configuration.
     * @param {Object} owner - The owner of the component instance.
     * @param {Object} config - The configuration data for the activity flow.
     */
    constructor(owner, { config, configManagerContext }) {
        super(...arguments);
        this.config = config;

        configManagerContext.on('onConfigChanged', (newConfig) => {
            this.changeConfig(newConfig);
        });
    }

    /**
     * Action to initialize the graph on the JointJS paper instance.
     * @param {Object} paper - The JointJS paper instance.
     * @param {Object} graph - The JointJS graph instance.
     */
    @action initializeGraph({ paper, graph }) {
        this.paper = paper;
        this.graph = graph;
        this.initializeActivityJointModel();
        this.initializeActivityFlow();
        this.listenForElementClicks();
    }

    /**
     * Zooms in by scaling the paper.
     *
     * @return {void}
     * @memberof OrderConfigManagerActivityFlowComponent
     */
    @action zoomIn() {
        const currentScale = this.paper.scale();
        const currentScaleSx = currentScale.sx;
        if (currentScaleSx >= 1.2) {
            return;
        }

        this.paper.scale(currentScaleSx + 0.2);
    }

    /**
     * Zooms out by scaling the paper.
     *
     * @return {void}
     * @memberof OrderConfigManagerActivityFlowComponent
     */
    @action zoomOut() {
        const currentScale = this.paper.scale();
        const currentScaleSx = currentScale.sx;
        if (currentScaleSx <= 0.2) {
            return;
        }

        this.paper.scale(currentScaleSx - 0.2);
    }

    /**
     * Handles the reset of the config.
     *
     * @memberof OrderConfigManagerActivityFlowComponent
     */
    @action resetConfig() {
        this.clearFlow();
        const defaultActivities = this.getDefaultActivities();
        this.addMultipleLinearActivitiesToFlowMap(defaultActivities);
    }

    /**
     * Handles the change of a config.
     *
     * @param {OrderConfigModel} newConfig
     * @memberof OrderConfigManagerActivityFlowComponent
     */
    changeConfig(newConfig) {
        this.clearGraph({
            onAfter: () => {
                this.config = newConfig;
                this.initializeActivityFlow();
                this.listenForElementClicks();
            },
        });
    }

    /**
     * Handles the reset of the config.
     *
     * @memberof OrderConfigManagerActivityFlowComponent
     */
    clearGraph(options = {}) {
        if (typeof options.onBefore === 'function') {
            options.onBefore();
        }
        for (let activityCode in this.flow) {
            const activity = this.flow[activityCode];
            const node = activity.get('node');
            if (node) {
                node.remove();
            }
        }
        this.graph.clear();
        if (typeof options.onAfter === 'function') {
            options.onAfter();
        }
    }

    /**
     * Listens for element click events within the JointJS paper.
     */
    listenForElementClicks() {
        if (this.listeningForClicks === true) return;

        this.paper.on('element:pointerdown', (elementView, event) => {
            this.onActivityClicked(elementView);
            contextComponentCallback(this, 'onActivityClicked', elementView, event);
        });
        this.listeningForClicks = true;
    }

    /**
     * Initializes the custom JointJS shapes used in the activity flow.
     */
    initializeActivityJointModel() {
        joint.shapes.fleetbase = {};
        joint.shapes.fleetbase.Activity = joint.shapes.standard.Rectangle.define(
            'fleetbase.Activity',
            {
                attrs: {
                    rect: { stroke: 'none', fillOpacity: 0 },
                    text: {
                        textVerticalAnchor: 'middle',
                        textAnchor: 'middle',
                        refX: '50%',
                        refY: '50%',
                        fontSize: 14,
                        fill: '#333',
                    },
                },
            },
            {
                markup: [
                    {
                        tagName: 'rect',
                        selector: 'body',
                        className: 'flow-activity',
                    },
                    {
                        tagName: 'rect',
                        selector: 'pill',
                        className: 'flow-activity-status-pill',
                    },
                    {
                        tagName: 'text',
                        selector: 'code',
                    },
                    {
                        tagName: 'text',
                        selector: 'status',
                    },
                    {
                        tagName: 'text',
                        selector: 'details',
                    },
                ],
            }
        );
    }

    /**
     * Asynchronously saves the current state of the activity flow.
     * @returns {Generator}
     */
    @task *save() {
        const flow = this.serializeFlow();
        this.config.set('flow', flow);
        yield this.config.save().then((config) => {
            this.changeConfig(config);
        });
    }

    /**
     * If any context is provided then initialize the state.
     *
     * @memberof OrderConfigManagerCustomFieldsComponent
     */
    initializeContext() {
        next(this, () => {
            const { context, contextModel } = this.args;
            if (typeof context === 'string' && contextModel === 'activity') {
                const contextActivity = Object.values(this.flow).find((activity) => activity.get('internalId') === context);
                if (contextActivity) {
                    this.editActivity(contextActivity);
                }
            }
        });
    }

    /**
     * Serializes the current activity flow into a JSON-compatible format.
     * @returns {Object} The serialized activity flow.
     */
    serializeFlow() {
        const serialized = {};
        const keys = Object.keys(this.flow);
        keys.forEach((key) => {
            const activity = this.flow[key];
            // remove node
            activity.set('node', undefined);
            // remove ids
            activity.set('id', undefined);
            activity.set('parentId', undefined);
            // remove internal model
            activity.set('_internalModel', undefined);
            // map activities into id and code string
            const activities = activity.get('activities');
            activity.set(
                'activities',
                activities.map((_activity) => {
                    return _activity.get('code');
                })
            );
            serialized[key] = activity.content;
        });

        return serialized;
    }

    /**
     * Deserializes the incoming activity flow and reconstructs the activity graph.
     * @param {Object} incomingFlow - The incoming serialized activity flow.
     */
    deserializeFlow(incomingFlow) {
        const deserializedFlow = {};
        const keys = Object.keys(incomingFlow);
        keys.forEach((key) => {
            const activity = this.deserializeActivity(incomingFlow[key], incomingFlow);
            deserializedFlow[activity.get('code')] = activity;
        });

        this.clearFlow();
        this.flow = deserializedFlow;
        this.plotFlowOnGraph();

    }

    /**
     * Deserializes a single activity.
     * @param {Object} activityObject - Serialized activity data.
     * @param {Object} incomingFlow - The entire incoming serialized activity flow for reference.
     * @returns {Object} Deserialized activity object.
     */
    deserializeActivity(activityObject, incomingFlow) {
        const activity = createFlowActivity(activityObject.code, activityObject.status, activityObject.details, activityObject.sequence, activityObject.color, {
            key: activityObject.key,
            logic: activityObject.logic ?? [],
            events: activityObject.events ?? [],
            entities: activityObject.entities ?? [],
            actions: activityObject.actions ?? [],
            require_pod: activityObject.require_pod ?? false,
            pod_method: activityObject.pod_method ?? 'scan',
            complete: activityObject.complete ?? false,
            internalId: activityObject.internalId ?? generateUUID(),
        });
        const { activities } = activityObject;
        if (isArray(activities)) {
            activity.set(
                'activities',
                activities
                    .map((activityKey) => {
                        return this.deserializeActivity(incomingFlow[activityKey], incomingFlow);
                    })
                    .filter(Boolean)
            );
        }

        return activity;
    }

    /**
     * Creates and adds a link between a parent activity and a child activity on the graph.
     *
     * @param {Object} parentActivity - The activity object representing the source of the link.
     * @param {Object} childActivity - The activity object representing the target of the link.
     * @returns {Object} - The link object that has been added to the graph.
     */
    addLinkToGraph(parentActivity, childActivity) {
        const link = new joint.shapes.standard.Link({
            source: { id: parentActivity.get('id') },
            target: { id: childActivity.get('id') },
        });
        link.addTo(this.graph);
        return link;
    }

    /**
     * Handles activity clicks within the JointJS paper.
     * @param {Object} elementView - The JointJS element view of the clicked activity.
     */
    onActivityClicked(elementView) {
        // Disable editing activity if core service or if cannot view order config
        if (this.config.core_service || this.abilities.cannot('fleet-ops view order-config')) return;

        const { model } = elementView;
        const activity = this.getActivityById(model.id);
        if (activity) {
            const parentActivity = this.getParentActivity(activity);
            this.editActivity(activity, parentActivity);
        }
    }

    /**
     * Get the standard default activities which apply to every order.
     * @returns {Array}
     */
    getDefaultActivities() {
        const created = createFlowActivity('created', 'Order Created', 'New order was created.');
        const dispatched = createFlowActivity('dispatched', 'Order Dispatched', 'Order has been dispatched.');
        const started = createFlowActivity('started', 'Order Started', 'Order has been started');
        return [created, dispatched, started];
    }

    /**
     * Initializes the activity flow by either loading from configuration or creating a default flow.
     */
    initializeActivityFlow() {
        const hasFlow = this.config && Object.keys(this.config.flow).length > 0;
        if (hasFlow) {
            this.deserializeFlow(this.config.flow);
            this.plotFlowOnGraph();
            this.initializeContext();
            return;
        }

        this.clearFlow();
        const defaultActivities = this.getDefaultActivities();
        this.addMultipleLinearActivitiesToFlowMap(defaultActivities);
        this.initializeContext();
    }

    /**
     * Adds the activity to the internal flow mapping.
     * @param {Object} activity - The activity to add to the flow map.
     * @returns {Object} The updated flow map.
     */
    addActivityToFlowMap(activity) {
        this.flow = {
            ...this.flow,
            [activity.get('code')]: activity,
        };
        this.plotFlowOnGraph();
        return this.flow;
    }

    /**
     * Updates an existing activity in the flow map.
     * @param {Object} activity - The activity to update in the flow map.
     * @returns {Object} The updated flow map.
     */
    updateActivityInFlowMap(activity) {
        const flowClone = { ...this.flow };
        flowClone[activity.get('code')] = activity;
        this.flow = flowClone;
        this.plotFlowOnGraph();
        return this.flow;
    }

    /**
     * Creates a new activity node based on the provided activity and positioning data.
     * @param {Object} activity - The activity data.
     * @param {Object} positionals - Positioning information for the activity node.
     * @returns {Object} The created activity node.
     */
    createActivityNode(activity, positionals = {}) {
        const { width, height, x, y } = positionals;
        const wrappedDetails = joint.util.breakText(activity.get('details'), { width });
        const activityNode = new joint.shapes.fleetbase.Activity({
            position: { x, y },
            size: { width, height },
            attrs: {
                pill: {
                    ref: 'code',
                    refWidth: activity.get('code').length * 1.35,
                    refHeight: 5,
                    refX: -5,
                    refY: -2,
                    rx: 5,
                    ry: 5,
                    fill: '#374151',
                    stroke: '#374151',
                    strokeWidth: 1,
                },
                code: { ref: 'pill', text: activity.get('code'), fill: 'white', fontSize: 14, textAnchor: 'left', refX: 15, refY: 20, yAlignment: 'middle' },
                status: { text: activity.get('status'), fill: 'white', fontSize: 14, fontWeight: 'bold', refY: 40, refX: 10, textAnchor: 'left' },
                details: {
                    text: wrappedDetails,
                    fill: 'white',
                    refY: 60,
                    fontSize: 14,
                    refX: 10,
                    textAnchor: 'left',
                },
                body: { fill: activity.get('color'), stroke: '#374151', strokeWidth: 1, rx: 10, ry: 10 },
            },
            interactive: false,
            activity: activity,
        });

        activity.set('id', activityNode.id);
        activity.set('node', activityNode);

        return activity;
    }

    /**
     * Adds interactive tools (like remove and add buttons) to an activity node.
     * @param {Object} activity - The activity to which tools are to be added.
     * @param {Object} positionals - Positioning information for the tools.
     */
    addActivityNodeTools(activity, positionals = {}) {
        const activityNode = activity.get('node');
        if (!activityNode || this.config.core_service) {
            return;
        }
        const { width } = positionals;
        const removeButton = this.createActivityRemoveButton({ x: width });
        const addButton = this.createAddActivityButton(activity, { x: width });
        let tools = [];

        if (activity.get('code') === 'created' || activity.get('code') === 'dispatched') {
            tools = [];
        }

        if (activity.get('code') === 'started' && this.abilities.can('fleet-ops update order-config')) {
            tools = [addButton];
        }

        if (!this.immutableActivities.includes(activity.get('code')) && this.abilities.can('fleet-ops update order-config')) {
            tools = [removeButton, addButton];
        }

        const activityNodeView = activityNode.findView(this.paper);
        if (activityNodeView) {
            activityNodeView.addTools(
                new joint.dia.ToolsView({
                    tools,
                })
            );
        }
    }

    /**
     * Creates a remove button tool for an activity node.
     * @param {Object} props - Additional properties for the remove button tool.
     * @returns {Object} The remove button tool.
     */
    createActivityRemoveButton(props = {}) {
        const removeButton = new joint.elementTools.Remove({
            offset: { x: 0, y: -1 },
            focusOpacity: 0.5,
            rotate: true,
            y: 0,
            ...props,
            action: (evt, elementView, toolView) => {
                elementView.model.remove({ ui: true, tool: toolView.cid });
                this.removeActivityUsingElementView(elementView);
            },
        });

        return removeButton;
    }

    /**
     * Creates an 'Add' button tool for activity nodes, allowing users to add new linked activities.
     *
     * @param {Object} activity - The activity object to which the 'Add' button will be linked.
     * @param {Object} [props={}] - Additional properties to customize the button's appearance and behavior.
     * @returns {joint.elementTools.Button} - The configured 'Add' button tool.
     */
    createAddActivityButton(activity, props = {}) {
        const addButton = new joint.elementTools.Button({
            markup: [
                {
                    tagName: 'circle',
                    selector: 'button',
                    className: 'flow-activity-add-button',
                    attributes: {
                        r: 12,
                        fill: '#2563eb',
                        stroke: '#2563eb',
                        cursor: 'default',
                    },
                },
                {
                    tagName: 'path',
                    selector: 'icon',
                    attributes: {
                        d: 'M -4 0 L 4 0 M 0 -4 L 0 4',
                        fill: 'none',
                        stroke: '#FFFFFF',
                        strokeWidth: 2,
                        pointerEvents: 'none',
                    },
                },
            ],
            offset: { x: 2, y: 0 },
            focusOpacity: 0.5,
            rotate: true,
            y: '50%',
            ...props,
            action: () => {
                this.createNewActivity(activity);
            },
        });

        return addButton;
    }

    /**
     * Handles the removal of an activity from the graph using its view.
     *
     * @param {joint.dia.ElementView} elementView - The JointJS view for the element to be removed.
     */
    removeActivityUsingElementView(elementView) {
        const deletedActivityId = elementView.model.id;
        const deletedActivity = this.getActivityById(deletedActivityId);
        if (deletedActivity) {
            this.removeActivityTreeFromFlowMap(deletedActivity);
        }
    }

    /**
     * Retrieves an activity by its ID from the current flow.
     *
     * @param {string} id - The unique identifier for the activity.
     * @returns {Object|null} - The activity object if found, otherwise null.
     */
    getActivityById(id) {
        if (!id) {
            return null;
        }

        const activities = Object.values(this.flow);
        return activities.find((activity) => {
            return activity.get('id') === id;
        });
    }

    /**
     * Initializes the process to create a new activity, focusing the context panel on the new activity object.
     *
     * @param {Object} targetActivity - The activity object that will serve as the reference for the new activity.
     * @returns {Object} - The newly created activity object.
     */
    createNewActivity(targetActivity) {
        const activity = createFlowActivity();
        return this.editActivity(activity, targetActivity);
    }

    /**
     * Initiates the editing process for a given activity, handling immutable activities accordingly.
     *
     * @param {Object} activity - The activity object to be edited.
     * @param {Object} targetActivity - The target activity object that may be linked to the activity being edited.
     */
    editActivity(activity, targetActivity) {
        // if immutable do nothing
        if (this.immutableActivities.includes(activity.get('code'))) return;

        const contextualActivity = this._createContextualActivity(activity);
        contextComponentCallback(this, 'onContextChanged', contextualActivity);
        this.resourceContextPanel.open({
            content: 'activity/form',
            title: this.intl.t('common.create-new-resource', { resource: lowercase(this.intl.t('resource.activity')) }),
            panelContentClass: 'py-2 px-4',
            resource: contextualActivity,
            pojoResource: true,
            saveTask: inlineTask(() => {
                const existingActivity = this.flow[contextualActivity.get('code')];
                if (existingActivity && existingActivity.get('internalId') !== contextualActivity.get('srcInternalId')) {
                    return this.notifications.warning(this.intl.t('order-config-manager.activity-flow.edit-activity-unique-code-warning'));
                }

                contextComponentCallback(this, 'onContextChanged', null);
                this.addOrUpdateActivity(activity, contextualActivity, targetActivity);
                this.resourceContextPanel.closeAll();
            }),
            onClose: () => {
                contextComponentCallback(this, 'onContextChanged', null);
            },
        });
    }

    /**
     * Creates a contextual activity using ObjectProxy.
     *
     * This function wraps the content of a given activity inside an ObjectProxy,
     * allowing for proxy-based interaction with the activity's content. The function
     * also sets the 'id' of the newly created proxy to the 'internalId' of the activity.
     * This can be useful for tracking or referencing the original activity.
     *
     * @param {Object} activity - The activity object whose content needs to be proxied.
     * @returns {ObjectProxy} The created contextual activity, which is an ObjectProxy instance with the same content as the original activity, but with a reassigned 'id'.
     */
    _createContextualActivity(activity) {
        const contextualActivity = ObjectProxy.create({ content: { ...activity.get('content') } });
        // set persited id to id
        contextualActivity.set('srcInternalId', activity.get('internalId'));
        return contextualActivity;
    }

    /**
     * Find parent activity for given
     *
     * @param {ObjectProxy} activity - The activity object whose parent needs to be found.
     * @returns {ObjectProxy} The parent activity in the flow.
     */

    getParentActivity(activity) {
        const code = activity.get('code');
        const activities = Object.values(this.flow);
        return activities.find((value) => value.get('activities').includes(code));
    }

    /**
     * Update activity or add if new
     * @param {ObjectProxy} oldActivity - Activity to change or add
     * @param {ObjectProxy} editedActivity - Cloned activity with changes
     * @param {ObjectProxy} parentActivity - Parent activity if provided
     */
    addOrUpdateActivity(oldActivity, editedActivity, parentActivity) {
        // Check if it is new activity to add
        const edit = Object.values(this.flow).some((value) => value.get('internalId') == oldActivity.get('internalId'))
        if (edit) {
            // Edit activity
            const oldCode = oldActivity.get('code');
            const newCode = editedActivity.get('code');
            if (newCode != oldCode) {
                const activityNode = oldActivity.get('node');
                if (activityNode){
                    activityNode.remove();
                }
                delete this.flow[oldCode];
            }
            if (parentActivity) {
                const idx = parentActivity.get('activities').indexOf(oldCode);
                parentActivity.get('activities')[idx] = newCode;
            }
            this.updateActivityInFlowMap(editedActivity);

        } else {
            // Add new activity
            if (parentActivity) {
                parentActivity.get('activities').push(editedActivity.get('code'));
                this.addActivityToFlowMap(editedActivity);
            }
        }
    }

    /**
     * Clears flow but before removes nodes from activities in flow
     */
    clearFlow() {
        const activityCodes = Object.keys(this.flow);
        activityCodes.forEach((code) => {
            let activityNode = this.flow[code].get('node');
            if (activityNode) {
                activityNode.remove();
            }
        });
        this.clearGraph();
        this.flow = {};
    }

    /**
     * Determines the positioning for an activity node.
     * @param {Object} activity - The activity for which to determine positioning.
     * @param {Object} [parentActivity] - The parent activity, if applicable.
     * @returns {Object} Positioning information for the activity node.
     */
    getActivityPositioning(activity, parentActivity) {
        let parentActivitiesCodes = parentActivity ? parentActivity.get('activities') : [];
        parentActivitiesCodes = parentActivitiesCodes.filter((x) => this.flow[x].get('node'));
        const width = 250;
        const baseHeight = 90;
        const lineHeight = 10;
        const wrappedDetails = joint.util.breakText(activity.get('details'), { width });
        const numberOfLines = wrappedDetails.split('\n').length;
        const height = baseHeight + lineHeight * (numberOfLines - 1);
        let x = 100;
        let y = 100;
        if (parentActivity) {
            const parentActivityX = parentActivity.get('node').position().x;
            const parentActivityY = parentActivity.get('node').position().y;
            x = parentActivityX + width + 100;
            y = parentActivityY;
        }
        if (parentActivity) {
            const spacing = 50;
            // If there are already child activities, stack the new one below them
            if (parentActivitiesCodes.length > 0) {
                const lastActivityCode = parentActivitiesCodes[parentActivitiesCodes.length - 1];
                const lastActivityNode = this.flow[lastActivityCode].get('node');
                const lastActivityHeight = lastActivityNode.size().height;
                const lastActivityY = lastActivityNode.position().y;
                // Calculate new y position
                y = lastActivityY + lastActivityHeight + spacing;
            }
        }

        return {
            width,
            height,
            x,
            y,
        };
    }

    /**
     * Recursively adds child activities to a parent activity on the graph. It creates nodes for each child, adds them to the graph,
     * and creates links from the parent to each child. It then calls itself to add any children of the current child activities.
     * Finally, it repositions all child activities to maintain visual consistency.
     *
     * @param {Object} parentActivity - The parent activity to which child activities will be added.
     * @param {Array} [childActivitiesCodes=[]] - An array of child activity codes to be added. Defaults to an empty array.
     */
    addChildActivitiesToGraphByCodes(parentActivity, childActivitiesCodes = []) {
        if (!isArray(childActivitiesCodes)) {
            return;
        }
        childActivitiesCodes.forEach((childActivityCode, index) => {
            let childActivityObject = this.flow[childActivityCode];
            let childPositionals = this.getActivityPositioning(childActivityObject, parentActivity);
            let childActivity = this.createActivityNode(childActivityObject, childPositionals);
            childActivity.set('parentId', parentActivity.get('id'));
            childActivity.get('node').addTo(this.graph);
            this.addActivityNodeTools(childActivity, childPositionals);
            this.addLinkToGraph(parentActivity, childActivity);
            this.addChildActivitiesToGraphByCodes(childActivity, childActivity.get('activities'));
        });
    }

    /**
     * Adds multiple activities to the flow when provided as an array.
     * @param {Array} activities - An array of activities to be added sequentially.
     */
    addMultipleLinearActivitiesToFlowMap(activities = [], parentActivity = null) {
        if (!isArray(activities)) {
            return;
        }

        let lastActivity = parentActivity;
        activities.forEach((activityObject, index) => {
            
            if (lastActivity) {
                lastActivity.get('activities').push(activityObject.get('code'));
            }
            this.addActivityToFlowMap(activityObject);
            lastActivity = activityObject;
        });
        return;
    }

    /**
     * Plots flow on the graph.
     */
    plotFlowOnGraph() {
        this.clearGraph();
        const activity = this.flow['created'];
        if (!activity) return;
        const positionals = this.getActivityPositioning(activity);
        const parentActivity = this.createActivityNode(activity, positionals);
        parentActivity.get('node').addTo(this.graph);
        this.addActivityNodeTools(parentActivity, positionals);
        const childActivitiesCodes = parentActivity.get('activities');
        this.addChildActivitiesToGraphByCodes(parentActivity, childActivitiesCodes);
        this.repositionAllActivities();
    }

    /**
     * Remove an existing activity from the flow map.
     * @param {Object} activity - The activity to remove from the flow map.
     * @returns {Object} The updated flow map.
     */
    removeActivityTreeFromFlowMap(activity) {
        activity.get('activities').forEach((childActivityCode, index) => {
            this.removeActivityTreeFromFlowMap(this.flow[childActivityCode]);
        });
        const activityNode = activity.get('node');
        if (activityNode){
            activityNode.remove();
        }
        const parentActivity = Object.values(this.flow).find((objectValue) => {
            return objectValue.get('activities').includes(activity.get('code'));
        });
        if (parentActivity) {
            parentActivity.set('activities', parentActivity.get('activities').filter((value) => value != activity.get('code')));
        }
        delete this.flow[activity.get('code')];
        this.plotFlowOnGraph();
        return this.flow;
    }

    /**
     * Compute per activity slot count for plotting
     */
    computeNodeHeights() {
        const keys = Object.keys(this.flow);
        const heights = keys.reduce((o, key) => Object.assign(o, {[key]: 0}), {});
        const leafs = keys.filter((key) => this.flow[key].get('activities').length == 0);
        const parents = {};
        keys.forEach((key) => {
            this.flow[key].get('activities').forEach((value) => Object.assign(parents, {[value]: key}));
        });

        function updateHeight(key, height) {
            heights[key] += height;
            const parentKey = parents[key];
            if (parentKey) {
                updateHeight(parentKey, height);
            }
        }
        leafs.forEach((key) => {
            const height = this.flow[key].get('node').size().height;
            updateHeight(key, height);
        });
        keys.forEach((key) => {
            const nodeHeight = this.flow[key].get('node').size().height;
            heights[key] = Math.max(heights[key], nodeHeight);
        });
        return heights;
    }

    /**
     * Repositions all activities and their child activities.
     *
     * @memberof OrderConfigManagerActivityFlowComponent
     */
    repositionAllActivities() {
        const heights = this.computeNodeHeights();
        const parentActivity = this.flow['created'];
        if (parentActivity) {
            this.repositionChildActivities(parentActivity, heights);
        }
    }

    /**
     * Repositions all child activities in relation to the parent activity to maintain a consistent layout.
     *
     * @param {Object} parentActivity - The parent activity whose children will be repositioned.
     */
    repositionChildActivities(parentActivity, heights) {
        const activities = parentActivity.get('activities').map((code) => this.flow[code]).filter(Boolean);
        if (activities.length === 0) {
            return;
        }
        const spacingY = 50; // Vertical spacing between activities
        const parentY = parentActivity.get('node').position().y;
        const spacingX = 100; // Horizontal spacing between activities
        const parentX = parentActivity.get('node').position().x;
        const parentWidth = parentActivity.get('node').size().width;
        const childrenX = parentX + parentWidth + spacingX;
        let childrenY = parentY;
        activities.forEach((activity) => {
            activity.get('node').position(childrenX, childrenY);
            childrenY += heights[activity.get('code')] + spacingY;
            this.repositionChildActivities(activity, heights);
        });
    }
}
